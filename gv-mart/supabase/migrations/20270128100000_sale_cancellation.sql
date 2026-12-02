-- sale-cancellation (2026-12-02, owner). build-docs/features/sale-cancellation.md.
-- Cancel a whole sale (the up-to-3 bills create_sale makes in one transaction: same customer + same created_at),
-- refund what was paid less master-set deductions (capped at the amount paid), and undo what the sale set up:
-- open installation/delivery/warranty visits, warranties, AMC contract, redeemed/referrer points, referral bonus,
-- payment follow-up tasks, pending discount approval. The original bills keep their month (refund-month accounting);
-- cancelled bills leave Outstanding. Returned items are kept in `returns`: once in the shop the master chooses
-- "Add to inventory" (stock now) or "Needs service first" (a task; its final completion adds the stock, a cancel never
-- does, a send-back after restock takes it out again). An optional pick-up is a task for the person who collects.
-- Sales admin requests, master approves. create_sale is not changed.
begin;

-- 1. tables and columns ------------------------------------------------------------------------------------------------
create table public.sale_cancellations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  sale_created_at timestamptz not null,
  invoice_ids uuid[] not null check (cardinality(invoice_ids) between 1 and 3),
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected')),
  reason text not null check (btrim(reason) <> '' and length(reason) <= 500),
  proposed_deductions jsonb not null default '[]'::jsonb,
  pickup_requested boolean not null default false,
  pickup_assignee_id uuid references public.profiles (id) on delete set null,
  pickup_date date,
  pickup_address_id uuid references public.addresses (id) on delete set null,
  requested_by uuid default auth.uid() references public.profiles (id) on delete set null,
  requested_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  reject_reason text,
  deductions jsonb,
  bill_total numeric(12, 2),
  bill_gst numeric(12, 2),
  amount_paid numeric(12, 2),
  deduction_total numeric(12, 2),
  refund_amount numeric(12, 2),
  written_off numeric(12, 2),
  credit_total numeric(12, 2),
  credit_gst numeric(12, 2),
  credit_note_seq integer,
  refund_method public.payment_method,
  refund_reference text,
  refunded_at timestamptz,
  gift_returned boolean not null default false,
  pickup_task_id uuid references public.tasks (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sale_cancellations_decided check ((status = 'requested') = (decided_at is null)),
  constraint sale_cancellations_reject_reason check (status <> 'rejected' or nullif(btrim(reject_reason), '') is not null),
  constraint sale_cancellations_money check (status <> 'approved' or (
    credit_note_seq is not null and amount_paid >= 0 and deduction_total >= 0 and deduction_total <= amount_paid
    and refund_amount = amount_paid - deduction_total and written_off = bill_total - amount_paid
    and credit_total = bill_total - deduction_total)),
  constraint sale_cancellations_refund_method check (status <> 'approved' or refund_amount = 0 or refund_method is not null),
  constraint sale_cancellations_pickup_date check (not pickup_requested or pickup_date is not null),
  constraint sale_cancellations_credit_note unique (org_id, credit_note_seq)
);
-- one open/approved cancellation per sale; a rejected one may be asked again
create unique index sale_cancellations_open_uidx on public.sale_cancellations (org_id, customer_id, sale_created_at)
  where status in ('requested', 'approved');
create index sale_cancellations_org_status_idx on public.sale_cancellations (org_id, status, requested_at desc);
create index sale_cancellations_decided_idx on public.sale_cancellations (org_id, decided_at) where status = 'approved';
create trigger set_updated_at before update on public.sale_cancellations
  for each row execute function public.set_updated_at();
alter table public.sale_cancellations enable row level security;
revoke all on public.sale_cancellations from public, anon, authenticated;
grant select on public.sale_cancellations to authenticated;
create policy sale_cancellations_select_staff on public.sale_cancellations
  for select to authenticated using (org_id = public.current_org_id() and public.is_staff());
-- written only by the RPCs below (SECURITY DEFINER)

alter table public.invoices add column cancelled_at timestamptz;
alter table public.invoices add column cancellation_id uuid references public.sale_cancellations (id) on delete set null;
create index invoices_cancelled_idx on public.invoices (org_id) where cancelled_at is not null;

alter table public.warranties add column voided_at timestamptz;
alter table public.warranties add column void_reason text;

alter table public.returns add column cancellation_id uuid references public.sale_cancellations (id) on delete cascade;
alter table public.returns add column invoice_item_id uuid references public.invoice_items (id) on delete set null;
alter table public.returns add column stock_action text check (stock_action in ('restock', 'service'));
alter table public.returns add column service_task_id uuid references public.tasks (id) on delete set null;
alter table public.returns add column collected_at timestamptz;
alter table public.returns add column restocked_at timestamptz;
alter table public.returns add column decided_by uuid references public.profiles (id) on delete set null;
alter table public.returns add column decided_at timestamptz;
create index returns_cancellation_idx on public.returns (cancellation_id) where cancellation_id is not null;

-- 2. guards ------------------------------------------------------------------------------------------------------------
-- a cancelled bill's money never changes again, and a bill is cancelled only by approve_sale_cancellation
create or replace function public._trg_invoice_cancel_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.cancelled_at is not null and (
       new.cancelled_at is distinct from old.cancelled_at or new.cancellation_id is distinct from old.cancellation_id
    or new.total is distinct from old.total or new.amount_paid is distinct from old.amount_paid
    or new.payment_status is distinct from old.payment_status or new.subtotal is distinct from old.subtotal
    or new.discount is distinct from old.discount or new.gst is distinct from old.gst) then
    raise exception 'bill % is cancelled (credit note issued), it can no longer change', upper(left(old.id::text, 8));
  end if;
  if old.cancelled_at is null and (new.cancelled_at is not null or new.cancellation_id is not null)
     and coalesce(current_setting('app.sale_cancel', true), '') <> '1' then
    raise exception 'a bill is cancelled only through an approved sale cancellation';
  end if;
  return new;
end;
$$;
revoke all on function public._trg_invoice_cancel_guard() from public, anon, authenticated;
create trigger aa_invoice_cancel_guard before update on public.invoices
  for each row execute function public._trg_invoice_cancel_guard();

create or replace function public._trg_payment_cancelled_bill()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.invoices where id = new.invoice_id and cancelled_at is not null) then
    raise exception 'bill % is cancelled, no payment can be recorded on it', upper(left(new.invoice_id::text, 8));
  end if;
  return new;
end;
$$;
revoke all on function public._trg_payment_cancelled_bill() from public, anon, authenticated;
create trigger aa_payment_cancelled_bill before insert on public.payments
  for each row execute function public._trg_payment_cancelled_bill();

-- returns rows that belong to a sale cancellation change only through the RPCs (ops may still use the old manual form)
create or replace function public._trg_returns_cancellation_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and (
       (tg_op <> 'INSERT' and old.cancellation_id is not null)
    or (tg_op <> 'DELETE' and (new.cancellation_id is not null or new.stock_action is not null or new.service_task_id is not null
                               or new.collected_at is not null or new.restocked_at is not null or new.invoice_item_id is not null))) then
    raise exception 'returns: items of a cancelled sale are changed only from the Cancellations screen';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public._trg_returns_cancellation_guard() from public, anon, authenticated;
create trigger aa_returns_cancellation_guard before insert or update or delete on public.returns
  for each row execute function public._trg_returns_cancellation_guard();

-- 3. helpers -----------------------------------------------------------------------------------------------------------
-- deductions = [{type, amount, note}], returns the total; raises on anything malformed
create or replace function public._sale_cancel_deduction_total(p jsonb)
returns numeric language plpgsql immutable set search_path = public as $$
declare
  e jsonb;
  v_amt numeric;
  v_total numeric(12, 2) := 0;
begin
  if p is null or p = 'null'::jsonb then
    return 0;
  end if;
  if jsonb_typeof(p) <> 'array' then
    raise exception 'sale cancellation: deductions must be a list';
  end if;
  if jsonb_array_length(p) > 10 then
    raise exception 'sale cancellation: at most 10 deduction lines';
  end if;
  for e in select value from jsonb_array_elements(p) loop
    if jsonb_typeof(e) <> 'object' or coalesce(e ->> 'type', '') not in ('usage', 'delivery_travel', 'installation', 'damage', 'other') then
      raise exception 'sale cancellation: a deduction type must be usage, delivery_travel, installation, damage or other';
    end if;
    begin
      v_amt := (e ->> 'amount')::numeric;
    exception when others then
      v_amt := null;
    end;
    if v_amt is null or v_amt <= 0 or v_amt <> round(v_amt, 2) then
      raise exception 'sale cancellation: every deduction needs an amount above 0';
    end if;
    if nullif(btrim(e ->> 'note'), '') is null or length(btrim(e ->> 'note')) > 200 then
      raise exception 'sale cancellation: every deduction needs a note (up to 200 characters)';
    end if;
    v_total := v_total + v_amt;
  end loop;
  return v_total;
end;
$$;
revoke all on function public._sale_cancel_deduction_total(jsonb) from public, anon, authenticated;

-- the bills of one sale, locked; raises when the sale can't be cancelled
create or replace function public._sale_cancel_bills(p_invoice_id uuid, p_org_id uuid)
returns uuid[] language plpgsql security definer set search_path = public as $$
declare
  v_inv public.invoices;
  v_ids uuid[];
  v_busy text;
begin
  select * into v_inv from public.invoices where id = p_invoice_id and org_id = p_org_id;
  if v_inv.id is null then
    raise exception 'sale cancellation: bill not found';
  end if;
  if v_inv.type not in ('product', 'spare', 'amc') then
    raise exception 'sale cancellation: only product, spare and AMC sale bills can be cancelled';
  end if;
  select array_agg(g.id order by g.type, g.id) into v_ids
    from (select i.id, i.type from public.invoices i
           where i.org_id = p_org_id and i.customer_id = v_inv.customer_id and i.created_at = v_inv.created_at
             and i.type in ('product', 'spare', 'amc')
           order by i.id
           for update) g;
  if exists (select 1 from public.invoices i where i.id = any (v_ids) and i.cancelled_at is not null) then
    raise exception 'sale cancellation: this sale is already cancelled';
  end if;
  -- a technician's service bill (set on the ticket it completed, no salesperson) is not a sale
  if exists (select 1 from public.invoices i join public.service_tickets t on t.invoice_id = i.id
              where i.id = any (v_ids) and i.sold_by is null and t.status = 'completed') then
    raise exception 'sale cancellation: this is a service bill, not a sale';
  end if;
  select string_agg(coalesce(t.name_of_complaint, t.type::text), ', ') into v_busy
    from public.service_tickets t
   where t.status = 'in_progress'
     and (t.invoice_id = any (v_ids)
          or t.warranty_id in (select w.id from public.warranties w where w.invoice_id = any (v_ids))
          or t.contract_id in (select c.id from public.amc_contracts c where c.invoice_id = any (v_ids)));
  if v_busy is not null then
    raise exception 'sale cancellation: a technician is working on this sale right now (%) — wait until the job is finished or cancel the job first', v_busy;
  end if;
  return v_ids;
end;
$$;
revoke all on function public._sale_cancel_bills(uuid, uuid) from public, anon, authenticated;

create or replace function public._sale_cancel_address_text(p_address_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(a.full_address), ''),
                  nullif(concat_ws(', ', nullif(btrim(a.door_no), ''), nullif(btrim(a.building_name), ''), nullif(btrim(a.street_cross), ''),
                                   nullif(btrim(a.area), ''), nullif(btrim(a.district), ''), nullif(btrim(a.pincode), '')), ''))
    from public.addresses a where a.id = p_address_id
$$;
revoke all on function public._sale_cancel_address_text(uuid) from public, anon, authenticated;

create or replace function public._sale_cancel_check_pickup(
  p_org_id uuid, p_customer_id uuid, p_assignee_id uuid, p_date date, p_address_id uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_address uuid := p_address_id;
begin
  if p_assignee_id is null or not exists (
       select 1 from public.profiles p where p.id = p_assignee_id and p.org_id = p_org_id and p.is_active and p.role <> 'customer') then
    raise exception 'sale cancellation: choose who will collect the items (an active staff member or technician)';
  end if;
  if p_date is null or p_date < (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'sale cancellation: the pick-up date must be today or later';
  end if;
  if v_address is null then
    select a.id into v_address from public.addresses a where a.customer_id = p_customer_id and a.is_primary limit 1;
  end if;
  if v_address is null or not exists (
       select 1 from public.addresses a where a.id = v_address and a.customer_id = p_customer_id and a.org_id = p_org_id) then
    raise exception 'sale cancellation: the pick-up address must be one of this customer''s addresses';
  end if;
  return v_address;
end;
$$;
revoke all on function public._sale_cancel_check_pickup(uuid, uuid, uuid, date, uuid) from public, anon, authenticated;

create or replace function public._sale_cancel_notify_master(p_org_id uuid, p_type text, p_title text, p_body text, p_ref uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (org_id, role, type, title, body, ref_id)
  values (p_org_id, 'master', p_type, p_title, p_body, p_ref)
$$;
revoke all on function public._sale_cancel_notify_master(uuid, text, text, text, uuid) from public, anon, authenticated;

create or replace function public.credit_note_no(p_seq integer)
returns text language sql immutable as $$ select 'CN-' || lpad(p_seq::text, 4, '0') $$;
revoke all on function public.credit_note_no(integer) from public, anon;
grant execute on function public.credit_note_no(integer) to authenticated;

-- returned units back into the warehouse, once
create or replace function public._sale_return_restock(p_return_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.returns;
begin
  update public.returns set restocked_at = now(), status = 'completed', updated_at = now()
   where id = p_return_id and restocked_at is null
  returning * into r;
  if r.id is null then
    return;
  end if;
  insert into public.inventory (org_id, item_type, item_id, stock_qty, location)
  values (r.org_id, r.item_type, r.item_id, r.qty, 'warehouse')
  on conflict (org_id, item_type, item_id, location)
  do update set stock_qty = public.inventory.stock_qty + excluded.stock_qty, updated_at = now();
  insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id)
  values (r.org_id, r.item_type, r.item_id, r.qty, 'sale_return', r.id);
end;
$$;
revoke all on function public._sale_return_restock(uuid) from public, anon, authenticated;

-- a service task sent back after it restocked: the units come out again (refused if they were already used or sold)
create or replace function public._sale_return_unstock(p_return_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.returns;
begin
  select * into r from public.returns where id = p_return_id and restocked_at is not null for update;
  if r.id is null then
    return;
  end if;
  update public.inventory set stock_qty = stock_qty - r.qty, updated_at = now()
   where org_id = r.org_id and item_type = r.item_type and item_id = r.item_id and location = 'warehouse' and stock_qty >= r.qty;
  if not found then
    raise exception 'returns: the serviced units are no longer in stock (already used or sold), so this task cannot be sent back';
  end if;
  insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id)
  values (r.org_id, r.item_type, r.item_id, -r.qty, 'sale_return_undone', r.id);
  update public.returns set restocked_at = null, status = 'approved', updated_at = now() where id = r.id;
end;
$$;
revoke all on function public._sale_return_unstock(uuid) from public, anon, authenticated;

-- 4. request -----------------------------------------------------------------------------------------------------------
create or replace function public.request_sale_cancellation(
  p_invoice_id uuid,
  p_reason text,
  p_deductions jsonb default '[]'::jsonb,
  p_pickup boolean default false,
  p_pickup_assignee_id uuid default null,
  p_pickup_date date default null,
  p_pickup_address_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.current_org_id();
  v_ids uuid[];
  v_customer_id uuid;
  v_created timestamptz;
  v_paid numeric(12, 2);
  v_ded numeric(12, 2);
  v_address uuid;
  v_id uuid;
  v_customer text;
  v_me text;
begin
  if not public.is_sales_staff() then
    raise exception 'request_sale_cancellation: only a master or sales admin can ask to cancel a sale';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'request_sale_cancellation: give the reason the customer is cancelling';
  end if;
  if length(btrim(p_reason)) > 500 then
    raise exception 'request_sale_cancellation: the reason is too long (max 500 characters)';
  end if;
  v_ids := public._sale_cancel_bills(p_invoice_id, v_org);
  select customer_id, created_at into v_customer_id, v_created from public.invoices where id = p_invoice_id;
  if exists (select 1 from public.sale_cancellations c
              where c.org_id = v_org and c.customer_id = v_customer_id and c.sale_created_at = v_created and c.status = 'requested') then
    raise exception 'request_sale_cancellation: a cancellation request for this sale is already waiting for the master';
  end if;
  select coalesce(sum(amount_paid), 0) into v_paid from public.invoices where id = any (v_ids);
  v_ded := public._sale_cancel_deduction_total(coalesce(p_deductions, '[]'::jsonb));
  if v_ded > v_paid then
    raise exception 'request_sale_cancellation: deductions (%) cannot be more than the customer paid (%)', v_ded, v_paid;
  end if;
  if coalesce(p_pickup, false) then
    v_address := public._sale_cancel_check_pickup(v_org, v_customer_id, p_pickup_assignee_id, p_pickup_date, p_pickup_address_id);
  end if;

  begin
  insert into public.sale_cancellations (
    org_id, customer_id, sale_created_at, invoice_ids, reason, proposed_deductions,
    pickup_requested, pickup_assignee_id, pickup_date, pickup_address_id)
  values (
    v_org, v_customer_id, v_created, v_ids, btrim(p_reason), coalesce(p_deductions, '[]'::jsonb),
    coalesce(p_pickup, false),
    case when coalesce(p_pickup, false) then p_pickup_assignee_id end,
    case when coalesce(p_pickup, false) then p_pickup_date end,
    v_address)
  returning id into v_id;
  exception when unique_violation then
    raise exception 'request_sale_cancellation: this sale already has an open or approved cancellation';
  end;

  if not public.is_master() then
    select name into v_customer from public.customers where id = v_customer_id;
    select full_name into v_me from public.profiles where id = auth.uid();
    perform public._sale_cancel_notify_master(v_org, 'sale_cancel_requested', 'Sale cancellation requested',
      format('%s asked to cancel the sale to %s (bill %s): %s', coalesce(v_me, 'Sales'), coalesce(v_customer, 'customer'),
             upper(left(p_invoice_id::text, 8)), btrim(p_reason)), v_id);
  end if;
  return v_id;
end;
$$;
revoke all on function public.request_sale_cancellation(uuid, text, jsonb, boolean, uuid, date, uuid) from public, anon;
grant execute on function public.request_sale_cancellation(uuid, text, jsonb, boolean, uuid, date, uuid) to authenticated;

-- 5. approve -----------------------------------------------------------------------------------------------------------
create or replace function public.approve_sale_cancellation(
  p_id uuid,
  p_deductions jsonb default null,          -- null = keep the requested deductions
  p_refund_method public.payment_method default null,
  p_refund_reference text default null,
  p_gift_returned boolean default false,
  p_pickup boolean default null,            -- null = keep the request's pick-up choice
  p_pickup_assignee_id uuid default null,
  p_pickup_date date default null,
  p_pickup_address_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.current_org_id();
  c public.sale_cancellations;
  v_ids uuid[];
  v_ded_json jsonb;
  v_ded numeric(12, 2);
  v_total numeric(12, 2);
  v_gst numeric(12, 2);
  v_paid numeric(12, 2);
  v_refund numeric(12, 2);
  v_credit numeric(12, 2);
  v_seq integer;
  v_cn text;
  v_note text;
  v_cheque text;
  v_tickets uuid[];
  v_warranties integer := 0;
  v_amc integer := 0;
  v_points integer := 0;
  v_ref record;
  v_pickup boolean;
  v_assignee uuid;
  v_date date;
  v_address uuid;
  v_task uuid;
  v_customer text;
  v_mobile text;
  v_items text;
  v_gift_rows integer := 0;
  v_paid_bonus integer := 0;
begin
  if not public.is_master() then
    raise exception 'approve_sale_cancellation: only the master can approve a cancellation and refund';
  end if;
  select * into c from public.sale_cancellations where id = p_id and org_id = v_org for update;
  if c.id is null then
    raise exception 'approve_sale_cancellation: cancellation not found';
  end if;
  if c.status <> 'requested' then
    raise exception 'approve_sale_cancellation: this cancellation is already %', c.status;
  end if;

  -- re-check the sale now (a payment, a cheque or a started job may have happened since the request)
  v_ids := public._sale_cancel_bills(c.invoice_ids[1], v_org);
  if not (v_ids @> c.invoice_ids and c.invoice_ids @> v_ids) then
    raise exception 'approve_sale_cancellation: the bills of this sale changed since the request — reject it and ask again';
  end if;
  select string_agg('#' || q.cheque_no, ', ') into v_cheque
    from public.cheque_clearances q where q.invoice_id = any (v_ids) and q.status = 'pending';
  if v_cheque is not null then
    raise exception 'approve_sale_cancellation: cheque % is not cleared yet — mark it cleared or bounced first, then approve', v_cheque;
  end if;

  select coalesce(sum(total), 0), coalesce(sum(gst), 0), coalesce(sum(amount_paid), 0)
    into v_total, v_gst, v_paid
    from public.invoices where id = any (v_ids);
  v_ded_json := coalesce(p_deductions, c.proposed_deductions, '[]'::jsonb);
  v_ded := public._sale_cancel_deduction_total(v_ded_json);
  if v_ded > v_paid then
    raise exception 'approve_sale_cancellation: deductions (%) cannot be more than the customer paid (%)', v_ded, v_paid;
  end if;
  v_refund := v_paid - v_ded;
  v_credit := v_total - v_ded;
  if v_refund > 0 then
    if p_refund_method is null then
      raise exception 'approve_sale_cancellation: choose how the % refund is paid', v_refund;
    end if;
    if p_refund_method::text <> 'cash' and nullif(btrim(p_refund_reference), '') is null then
      raise exception 'approve_sale_cancellation: a % refund needs its reference (transaction / cheque number)', p_refund_method;
    end if;
    if length(btrim(p_refund_reference)) > 60 then
      raise exception 'approve_sale_cancellation: refund reference is too long (max 60 characters)';
    end if;
  end if;
  if coalesce(p_gift_returned, false)
     and not exists (select 1 from public.gift_logs gl where gl.invoice_id = any (v_ids)) then
    raise exception 'approve_sale_cancellation: no gift was given with this sale';
  end if;

  v_pickup := coalesce(p_pickup, c.pickup_requested);
  if v_pickup then
    v_assignee := case when p_pickup is null then c.pickup_assignee_id else p_pickup_assignee_id end;
    v_date := case when p_pickup is null then c.pickup_date else p_pickup_date end;
    v_address := public._sale_cancel_check_pickup(v_org, c.customer_id, v_assignee,
      v_date, case when p_pickup is null then c.pickup_address_id else p_pickup_address_id end);
  end if;

  -- credit note number: one sequence per org, serialised on the org's settings row
  perform 1 from public.settings where org_id = v_org for update;
  select coalesce(max(credit_note_seq), 0) + 1 into v_seq from public.sale_cancellations where org_id = v_org;
  v_cn := public.credit_note_no(v_seq);
  v_note := 'Sale cancelled (credit note ' || v_cn || '): ' || c.reason;

  update public.sale_cancellations
     set status = 'approved', decided_by = auth.uid(), decided_at = now(),
         deductions = v_ded_json, bill_total = v_total, bill_gst = v_gst, amount_paid = v_paid,
         deduction_total = v_ded, refund_amount = v_refund, written_off = v_total - v_paid,
         credit_total = v_credit, credit_gst = case when v_total > 0 then round(v_gst * v_credit / v_total, 2) else 0 end,
         credit_note_seq = v_seq,
         refund_method = case when v_refund > 0 then p_refund_method end,
         refund_reference = case when v_refund > 0 then nullif(btrim(p_refund_reference), '') end,
         refunded_at = case when v_refund > 0 then now() end,
         gift_returned = coalesce(p_gift_returned, false),
         pickup_requested = v_pickup,
         pickup_assignee_id = case when v_pickup then v_assignee end,
         pickup_date = case when v_pickup then v_date end,
         pickup_address_id = case when v_pickup then v_address end
   where id = c.id;

  -- the bills
  perform set_config('app.sale_cancel', '1', true);
  update public.invoices set cancelled_at = now(), cancellation_id = c.id where id = any (v_ids);
  perform set_config('app.sale_cancel', '', true);

  -- open visits of the sale (installation / delivery on the bill, warranty visits); finished ones stay as history
  select coalesce(array_agg(t.id), '{}') into v_tickets
    from public.service_tickets t
   where t.org_id = v_org and t.status in ('open', 'assigned')
     and (t.invoice_id = any (v_ids) or t.warranty_id in (select w.id from public.warranties w where w.invoice_id = any (v_ids)));
  update public.service_tickets
     set status = 'cancelled', cancellation_reason = v_note, cancelled_at = now(), cancelled_by = auth.uid(), updated_at = now()
   where id = any (v_tickets);
  update public.appointments set status = 'cancelled', technician_id = null, updated_at = now()
   where ticket_id = any (v_tickets) and status in ('scheduled', 'in_progress');
  update public.notifications set is_read = true
   where type = 'ticket_unassigned' and ref_id = any (v_tickets) and is_read = false;

  update public.warranties set voided_at = now(), void_reason = v_note, next_service_date = null, updated_at = now()
   where invoice_id = any (v_ids) and voided_at is null;
  get diagnostics v_warranties = row_count;

  for v_ref in select ac.id from public.amc_contracts ac where ac.invoice_id = any (v_ids) and ac.cancelled_at is null loop
    perform public.cancel_amc_contract(v_ref.id, v_note);
    v_amc := v_amc + 1;
  end loop;

  -- returned items (one row per bill line, + the gift when it comes back)
  insert into public.returns (org_id, invoice_id, invoice_item_id, item_type, item_id, qty, reason, status, cancellation_id, collected_at)
  select v_org, ii.invoice_id, ii.id, ii.item_type, ii.item_id, ii.qty, c.reason, 'approved', c.id,
         case when v_pickup then null else now() end
    from public.invoice_items ii
   where ii.invoice_id = any (v_ids) and ii.item_type in ('product', 'spare') and ii.qty > 0;
  if coalesce(p_gift_returned, false) then
    insert into public.returns (org_id, invoice_id, item_type, item_id, qty, reason, status, cancellation_id, collected_at)
    select v_org, min(gl.invoice_id::text)::uuid, 'gift', gl.gift_id, count(*)::int, c.reason, 'approved', c.id,
           case when v_pickup then null else now() end
      from public.gift_logs gl where gl.invoice_id = any (v_ids)
     group by gl.gift_id;
    get diagnostics v_gift_rows = row_count;
  end if;

  -- points the customer used on this sale come back
  select coalesce(-sum(rp.points), 0) into v_points
    from public.referral_points rp
   where rp.org_id = v_org and rp.customer_id = c.customer_id and rp.reason = 'redeemed_on_sale' and rp.ref_id = any (v_ids);
  if v_points > 0 then
    insert into public.referral_points (org_id, customer_id, points, reason, ref_id, source)
    values (v_org, c.customer_id, v_points, 'restored_on_sale_cancel', c.id, 'sale_cancel');
  end if;
  -- the referrer's customer-referral points, when no other paid bill of this customer remains
  if not exists (select 1 from public.invoices i
                  where i.org_id = v_org and i.customer_id = c.customer_id and i.payment_status = 'paid' and i.cancelled_at is null)
     and not exists (select 1 from public.referral_points x
                      where x.org_id = v_org and x.source = 'customer_referral_reversal' and x.ref_id = c.customer_id) then
    insert into public.referral_points (org_id, customer_id, points, reason, ref_id, source)
    select v_org, rp.customer_id, -rp.points, 'referral_reversed_sale_cancelled', c.customer_id, 'customer_referral_reversal'
      from public.referral_points rp
     where rp.org_id = v_org and rp.source = 'customer_referral' and rp.ref_id = c.customer_id and rp.points > 0;
  end if;

  -- staff / technician referral bonus qualified by these bills
  update public.referral_bonus_events
     set status = 'voided', voided_at = now(), voided_by = auth.uid(), void_reason = v_note
   where org_id = v_org and qualifying_ref_id = any (v_ids) and status in ('pending', 'approved');
  select count(*) into v_paid_bonus from public.referral_bonus_events
   where org_id = v_org and qualifying_ref_id = any (v_ids) and status = 'paid';
  if v_paid_bonus > 0 then
    perform public._sale_cancel_notify_master(v_org, 'sale_cancel_bonus_paid', 'Referral bonus already paid',
      format('A referral bonus was already paid for the sale cancelled with %s. Recover it with a salary adjustment if needed.', v_cn), c.id);
  end if;

  -- money tasks and approvals of these bills
  update public.tasks set status = 'cancelled', status_reason = v_note
   where org_id = v_org and ref_type = 'invoice_payment_followup' and ref_id = any (v_ids) and status in ('open', 'rolled');
  update public.approvals set status = 'rejected', approver_id = auth.uid(), updated_at = now()
   where org_id = v_org and type = 'discount' and ref_id = any (v_ids) and status = 'pending';

  -- pick-up: a task for whoever collects
  if v_pickup then
    select name, mobile into v_customer, v_mobile from public.customers where id = c.customer_id;
    select string_agg(coalesce(p.name, s.name, g.name, r.item_type::text) || ' x' || r.qty, ', ' order by r.created_at)
      into v_items
      from public.returns r
      left join public.products p on r.item_type = 'product' and p.id = r.item_id
      left join public.spares s on r.item_type = 'spare' and s.id = r.item_id
      left join public.gifts g on r.item_type = 'gift' and g.id = r.item_id
     where r.cancellation_id = c.id;
    insert into public.tasks (org_id, assignee_id, assigned_by, title, description, due_date, source, ref_type, ref_id)
    values (v_org, v_assignee, auth.uid(),
            format('Collect returned items from %s — %s', coalesce(v_customer, 'customer'), v_cn),
            format(E'Items: %s\nAddress: %s\nPhone: %s\nReason: %s', coalesce(v_items, '—'),
                   coalesce(public._sale_cancel_address_text(v_address), '—'), coalesce(v_mobile, '—'), c.reason),
            v_date, 'system', 'sale_return_pickup', c.id)
    returning id into v_task;
    update public.sale_cancellations set pickup_task_id = v_task where id = c.id;
  end if;

  if c.requested_by is not null and c.requested_by is distinct from auth.uid() then
    insert into public.notifications (org_id, user_id, type, title, body, ref_id)
    values (v_org, c.requested_by, 'sale_cancel_approved', 'Sale cancellation approved',
            format('%s approved. Refund %s.', v_cn, to_char(v_refund, 'FM999999999990.00')), c.id);
  end if;

  perform public._sync_outstanding_tasks_for_org(v_org);
  perform public.close_outstanding_reminders_if_zero(c.customer_id);

  return jsonb_build_object(
    'credit_note_no', v_cn, 'refund_amount', v_refund, 'deduction_total', v_ded, 'written_off', v_total - v_paid,
    'credit_total', v_credit, 'visits_cancelled', coalesce(array_length(v_tickets, 1), 0), 'warranties_voided', v_warranties,
    'amc_cancelled', v_amc, 'points_restored', v_points, 'pickup_task_id', v_task, 'gift_rows', v_gift_rows);
end;
$$;
revoke all on function public.approve_sale_cancellation(uuid, jsonb, public.payment_method, text, boolean, boolean, uuid, date, uuid) from public, anon;
grant execute on function public.approve_sale_cancellation(uuid, jsonb, public.payment_method, text, boolean, boolean, uuid, date, uuid) to authenticated;

-- 6. reject / withdraw -------------------------------------------------------------------------------------------------
create or replace function public.reject_sale_cancellation(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.sale_cancellations;
begin
  select * into c from public.sale_cancellations where id = p_id and org_id = public.current_org_id() for update;
  if c.id is null then
    raise exception 'reject_sale_cancellation: cancellation not found';
  end if;
  -- the master rejects; the person who asked may withdraw their own request
  if not (public.is_master() or (public.is_sales_staff() and c.requested_by = auth.uid())) then
    raise exception 'reject_sale_cancellation: only the master (or the person who asked) can close this request';
  end if;
  if c.status <> 'requested' then
    raise exception 'reject_sale_cancellation: this cancellation is already %', c.status;
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'reject_sale_cancellation: give a reason';
  end if;
  update public.sale_cancellations
     set status = 'rejected', decided_by = auth.uid(), decided_at = now(), reject_reason = left(btrim(p_reason), 500)
   where id = c.id;
  if c.requested_by is not null and c.requested_by is distinct from auth.uid() then
    insert into public.notifications (org_id, user_id, type, title, body, ref_id)
    values (c.org_id, c.requested_by, 'sale_cancel_rejected', 'Sale cancellation not approved', btrim(p_reason), c.id);
  end if;
end;
$$;
revoke all on function public.reject_sale_cancellation(uuid, text) from public, anon;
grant execute on function public.reject_sale_cancellation(uuid, text) to authenticated;

-- 7. items reached the shop (customer brought them, or override when the pick-up task isn't used) --------------------
create or replace function public.mark_return_collected(p_cancellation_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  c public.sale_cancellations;
  v_n integer;
begin
  if not public.is_ops_staff() then
    raise exception 'mark_return_collected: only the master or operations can receive returned items';
  end if;
  select * into c from public.sale_cancellations where id = p_cancellation_id and org_id = public.current_org_id() for update;
  if c.id is null or c.status <> 'approved' then
    raise exception 'mark_return_collected: no approved cancellation found';
  end if;
  update public.returns set collected_at = now(), updated_at = now()
   where cancellation_id = c.id and collected_at is null and status = 'approved';
  get diagnostics v_n = row_count;
  if c.pickup_task_id is not null then
    update public.tasks set status = 'cancelled', status_reason = 'Items received at the shop'
     where id = c.pickup_task_id and status in ('open', 'rolled');
  end if;
  return v_n;
end;
$$;
revoke all on function public.mark_return_collected(uuid) from public, anon;
grant execute on function public.mark_return_collected(uuid) to authenticated;

-- 8. stock decision per returned line ----------------------------------------------------------------------------------
create or replace function public.decide_returned_stock(
  p_return_id uuid, p_action text, p_assignee_id uuid default null, p_due_date date default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  r public.returns;
  v_task uuid;
  v_name text;
  v_cn text;
  v_customer text;
begin
  if not public.is_ops_staff() then
    raise exception 'decide_returned_stock: only the master or operations can decide returned stock';
  end if;
  select * into r from public.returns where id = p_return_id and org_id = public.current_org_id() for update;
  if r.id is null or r.cancellation_id is null then
    raise exception 'decide_returned_stock: returned item not found';
  end if;
  if r.stock_action is not null or r.status <> 'approved' then
    raise exception 'decide_returned_stock: this item is already decided';
  end if;
  if r.collected_at is null then
    raise exception 'decide_returned_stock: the item has not reached the shop yet — mark it received first';
  end if;
  if p_action = 'restock' then
    update public.returns set stock_action = 'restock', decided_by = auth.uid(), decided_at = now() where id = r.id;
    perform public._sale_return_restock(r.id);
    return null;
  elsif p_action = 'service' then
    if p_assignee_id is null or not exists (
         select 1 from public.profiles p where p.id = p_assignee_id and p.org_id = r.org_id and p.is_active and p.role <> 'customer') then
      raise exception 'decide_returned_stock: choose who will service the item';
    end if;
    if p_due_date is null or p_due_date < (now() at time zone 'Asia/Kolkata')::date then
      raise exception 'decide_returned_stock: the service due date must be today or later';
    end if;
    select coalesce(p.name, s.name, g.name, r.item_type::text) into v_name
      from (select 1) x
      left join public.products p on r.item_type = 'product' and p.id = r.item_id
      left join public.spares s on r.item_type = 'spare' and s.id = r.item_id
      left join public.gifts g on r.item_type = 'gift' and g.id = r.item_id;
    select public.credit_note_no(sc.credit_note_seq), cu.name into v_cn, v_customer
      from public.sale_cancellations sc join public.customers cu on cu.id = sc.customer_id where sc.id = r.cancellation_id;
    insert into public.tasks (org_id, assignee_id, assigned_by, title, description, due_date, source, ref_type, ref_id)
    values (r.org_id, p_assignee_id, auth.uid(),
            format('Service returned %s x%s before it goes back to stock', v_name, r.qty),
            format(E'Returned by %s (%s). Reason: %s\nComplete this task when the item is repaired: it is then added to inventory. Cancel it (with a reason) if it cannot be repaired: it is not added.',
                   coalesce(v_customer, 'customer'), v_cn, coalesce(r.reason, '—')),
            p_due_date, 'system', 'sale_return_service', r.id)
    returning id into v_task;
    update public.returns set stock_action = 'service', service_task_id = v_task, decided_by = auth.uid(), decided_at = now(), updated_at = now()
     where id = r.id;
    return v_task;
  else
    raise exception 'decide_returned_stock: choose "restock" or "service"';
  end if;
end;
$$;
revoke all on function public.decide_returned_stock(uuid, text, uuid, date) from public, anon;
grant execute on function public.decide_returned_stock(uuid, text, uuid, date) to authenticated;

-- 9. the two task kinds drive the returned items ----------------------------------------------------------------------
create or replace function public._trg_sale_return_tasks()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_final boolean;
  v_old_final boolean;
begin
  if new.ref_type = 'sale_return_pickup' then
    if new.status = 'done' and old.status is distinct from 'done' then
      update public.returns set collected_at = now(), updated_at = now()
       where cancellation_id = new.ref_id and collected_at is null and status = 'approved';
      if found then
        perform public._sale_cancel_notify_master(new.org_id, 'sale_return_collected', 'Returned items collected',
          'Choose "Add to inventory" or "Needs service first" for each item in Returns → Cancellations.', new.ref_id);
      end if;
    elsif new.status = 'cancelled' and old.status is distinct from 'cancelled'
          and exists (select 1 from public.returns where cancellation_id = new.ref_id and collected_at is null and status = 'approved') then
      perform public._sale_cancel_notify_master(new.org_id, 'sale_return_pickup_cancelled', 'Pick-up of returned items cancelled',
        format('Reason: %s. Mark the items received when they reach the shop.', coalesce(new.status_reason, '—')), new.ref_id);
    end if;
    return null;
  end if;

  -- sale_return_service: finished = done and (no verification needed or verified)
  v_final := new.status = 'done' and (not new.verification_required or new.verified_at is not null);
  v_old_final := old.status = 'done' and (not old.verification_required or old.verified_at is not null);
  if v_final and not v_old_final then
    perform public._sale_return_restock(new.ref_id);
  elsif v_old_final and not v_final then
    perform public._sale_return_unstock(new.ref_id);
  end if;
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update public.returns set status = 'rejected', updated_at = now() where id = new.ref_id and restocked_at is null;
  end if;
  return null;
end;
$$;
revoke all on function public._trg_sale_return_tasks() from public, anon, authenticated;
create trigger zz_sale_return_tasks
  after update of status, verified_at on public.tasks
  for each row
  when (new.ref_type in ('sale_return_pickup', 'sale_return_service'))
  execute function public._trg_sale_return_tasks();

-- 10. Outstanding readers skip cancelled bills (written-off balance) ----------------------------------------------------
-- _sync_outstanding_tasks_for_org: live md5 1bed97eaa772001a8eb68a25d8ee89aa; cancelled bills leave Outstanding (2 place(s))
CREATE OR REPLACE FUNCTION public._sync_outstanding_tasks_for_org(p_org_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid;
  v_min_balance numeric;
  v_min_days integer;
  v_customer record;
  v_title text;
  v_existing_task_id uuid;
  v_existing_title text;
  v_created_or_updated int := 0;
  v_closed int := 0;
begin
  select coalesce(
           s.default_accounts_owner_id,
           (select p.id from public.profiles p
             where p.org_id = p_org_id and p.role = 'master' and p.is_active
             order by p.created_at asc limit 1)
         ),
         s.min_outstanding_balance,
         s.min_outstanding_days
    into v_owner, v_min_balance, v_min_days
  from public.settings s
  where s.org_id = p_org_id;

  if v_owner is null then
    -- no settings row, or no active master to fall back to -- nothing
    -- safe to assign a task to; skip this org for this run rather than
    -- raising and aborting every other org's sync.
    return 0;
  end if;

  for v_customer in
    select i.customer_id,
           sum(i.total - i.amount_paid) as outstanding,
           count(*) as invoice_count,
           min(i.created_at)::date as oldest_date,
           c.name as customer_name
    from public.invoices i
    join public.customers c on c.id = i.customer_id
    where i.org_id = p_org_id
      and i.payment_status <> 'paid'
      and i.total - i.amount_paid > 0 and i.cancelled_at is null
      and not public.is_test_customer(i.customer_id)
    group by i.customer_id, c.name
  loop
    select t.id, t.title into v_existing_task_id, v_existing_title
    from public.tasks t
    where t.org_id = p_org_id
      and t.ref_type = 'customer_outstanding'
      and t.ref_id = v_customer.customer_id
      and t.status = 'open';

    -- payment-followup (2026-12-01): no NEW customer task while a per-bill follow-up for this customer is open
    if v_customer.outstanding >= v_min_balance
       and (current_date - v_customer.oldest_date) >= v_min_days
       and (v_existing_task_id is not null or not exists (
             select 1 from public.tasks ft join public.invoices fi on fi.id = ft.ref_id
              where ft.org_id = p_org_id and ft.ref_type = 'invoice_payment_followup' and ft.status in ('open', 'rolled')
                and fi.customer_id = v_customer.customer_id)) then
      v_title := format('Follow up: %s outstanding (%s invoice%s) — %s',
                         to_char(v_customer.outstanding, 'FM999999999990.00'),
                         v_customer.invoice_count,
                         case when v_customer.invoice_count = 1 then '' else 's' end,
                         v_customer.customer_name);

      if v_existing_task_id is null then
        insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
        values (p_org_id, v_owner, v_owner, v_title, current_date, 'system', 'customer_outstanding', v_customer.customer_id);
        v_created_or_updated := v_created_or_updated + 1;
      elsif v_existing_title is distinct from v_title then
        update public.tasks set title = v_title, updated_at = now() where id = v_existing_task_id;
        v_created_or_updated := v_created_or_updated + 1;
      end if;
    end if;
    -- below-threshold-but-not-zero customers with an existing open task are
    -- deliberately left alone here -- only a real zero balance (below)
    -- closes a task, so a partial payment doesn't flip it open/closed
    -- every run.
  end loop;

  -- close every open customer_outstanding task whose customer now has zero
  -- qualifying outstanding (payment landed, credit note, etc).
  update public.tasks t
    set status = 'done', updated_at = now()
  where t.org_id = p_org_id
    and t.ref_type = 'customer_outstanding'
    and t.status = 'open'
    and not exists (
      select 1 from public.invoices i
      where i.org_id = p_org_id and i.customer_id = t.ref_id
        and i.payment_status <> 'paid' and i.total - i.amount_paid > 0 and i.cancelled_at is null
    );
  get diagnostics v_closed = row_count;

  return v_created_or_updated + v_closed;
end;
$function$;

-- report_customer_outstanding: live md5 93cf4b9787aa5c1e65453d21796075be; cancelled bills leave Outstanding (1 place(s))
CREATE OR REPLACE FUNCTION public.report_customer_outstanding(p_cursor uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS TABLE(customer_id uuid, customer_name text, outstanding_amount numeric, oldest_invoice_date date, open_reminder_count integer, next_reminder_at timestamp with time zone, open_task_count integer, task_assignee_name text, task_status text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.current_org_id();
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'report_customer_outstanding: master only';
  end if;

  return query
  with outstanding as (
    select
      i.customer_id as cid,
      sum(i.total - i.amount_paid) as outstanding_amount,
      min((i.created_at at time zone 'Asia/Kolkata')::date) as oldest_invoice_date
    from public.invoices i
    where i.org_id = v_org
      and i.payment_status <> 'paid'
      and i.total - i.amount_paid > 0 and i.cancelled_at is null
      and not public.is_test_customer(i.customer_id)
    group by i.customer_id
  ),
  reminders as (
    select r.customer_id as cid, count(*)::int as open_count, min(r.due_at) as next_due_at
    from public.customer_outstanding_reminders r
    where r.org_id = v_org and r.status = 'open'
    group by r.customer_id
  ),
  tasks_agg as (
    select
      l.customer_id as cid,
      count(*)::int as open_count,
      -- single representative row (assignee/status of the most-recently-created open task) for the list tile
      (array_agg(p.full_name order by t.created_at desc))[1] as assignee_name,
      (array_agg(t.status::text order by t.created_at desc))[1] as status
    from public.customer_outstanding_links l
    join public.tasks t on t.id = l.task_id
    left join public.profiles p on p.id = t.assignee_id
    where l.org_id = v_org and t.status = 'open'
    group by l.customer_id
  )
  select
    o.cid,
    c.name,
    o.outstanding_amount,
    o.oldest_invoice_date,
    coalesce(rem.open_count, 0),
    rem.next_due_at,
    coalesce(ta.open_count, 0),
    ta.assignee_name,
    ta.status
  from outstanding o
  join public.customers c on c.id = o.cid
  left join reminders rem on rem.cid = o.cid
  left join tasks_agg ta on ta.cid = o.cid
  where p_cursor is null or o.cid > p_cursor
  order by o.cid
  limit greatest(1, least(p_limit, 200));
end;
$function$;

-- report_customer_outstanding_detail: live md5 1c92824c3111e14f01b43246a3bc0f87; cancelled bills leave Outstanding (2 place(s))
CREATE OR REPLACE FUNCTION public.report_customer_outstanding_detail(p_customer uuid)
 RETURNS TABLE(customer_id uuid, customer_name text, outstanding_amount numeric, oldest_invoice_date date, open_reminder_count integer, next_reminder_at timestamp with time zone, open_task_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.current_org_id();
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'report_customer_outstanding_detail: master only';
  end if;

  return query
  select
    c.id,
    c.name,
    coalesce((
      select sum(i.total - i.amount_paid) from public.invoices i
      where i.org_id = v_org and i.customer_id = p_customer and i.payment_status <> 'paid' and i.total - i.amount_paid > 0 and i.cancelled_at is null
        and not public.is_test_customer(i.customer_id)
    ), 0),
    (select min((i.created_at at time zone 'Asia/Kolkata')::date) from public.invoices i
      where i.org_id = v_org and i.customer_id = p_customer and i.payment_status <> 'paid' and i.total - i.amount_paid > 0 and i.cancelled_at is null
        and not public.is_test_customer(i.customer_id)),
    (select count(*)::int from public.customer_outstanding_reminders r
      where r.org_id = v_org and r.customer_id = p_customer and r.status = 'open'),
    (select min(r.due_at) from public.customer_outstanding_reminders r
      where r.org_id = v_org and r.customer_id = p_customer and r.status = 'open'),
    (select count(*)::int from public.customer_outstanding_links l
      join public.tasks t on t.id = l.task_id
      where l.org_id = v_org and l.customer_id = p_customer and t.status = 'open')
  from public.customers c
  where c.id = p_customer and c.org_id = v_org;
end;
$function$;

-- close_outstanding_reminders_if_zero: live md5 e1a9a7a8c97cc1edcf1ca703669f8706; cancelled bills leave Outstanding (1 place(s))
CREATE OR REPLACE FUNCTION public.close_outstanding_reminders_if_zero(p_customer uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.current_org_id();
  v_outstanding numeric;
  v_closed int;
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'close_outstanding_reminders_if_zero: master only';
  end if;

  select coalesce(sum(i.total - i.amount_paid), 0) into v_outstanding
  from public.invoices i
  where i.org_id = v_org and i.customer_id = p_customer and i.payment_status <> 'paid' and i.total - i.amount_paid > 0 and i.cancelled_at is null;

  if v_outstanding > 0 then
    return 0;
  end if;

  with closed as (
    update public.customer_outstanding_reminders
      set status = 'done', source = 'system', closed_by = null, closed_at = now(),
          close_reason = 'outstanding reached zero'
      where org_id = v_org and customer_id = p_customer and status = 'open'
      returning 1
  )
  select count(*) into v_closed from closed;

  return v_closed;
end;
$function$;

-- close_outstanding_reminders_if_zero_bulk: live md5 f295799649beaa079a0edbca2ab66d95; cancelled bills leave Outstanding (1 place(s))
CREATE OR REPLACE FUNCTION public.close_outstanding_reminders_if_zero_bulk()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.current_org_id();
  v_total_closed int := 0;
  v_customer record;
  v_outstanding numeric;
  v_closed int;
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'close_outstanding_reminders_if_zero_bulk: master only';
  end if;

  for v_customer in
    select distinct customer_id
    from public.customer_outstanding_reminders
    where org_id = v_org and status = 'open'
  loop
    select coalesce(sum(i.total - i.amount_paid), 0) into v_outstanding
    from public.invoices i
    where i.org_id = v_org
      and i.customer_id = v_customer.customer_id
      and i.payment_status <> 'paid'
      and i.total - i.amount_paid > 0 and i.cancelled_at is null;

    if v_outstanding <= 0 then
      with closed as (
        update public.customer_outstanding_reminders
          set status = 'done', source = 'system', closed_by = null, closed_at = now(),
              close_reason = 'outstanding reached zero'
          where org_id = v_org and customer_id = v_customer.customer_id and status = 'open'
          returning 1
      )
      select count(*) into v_closed from closed;
      v_total_closed := v_total_closed + v_closed;
    end if;
  end loop;

  return v_total_closed;
end;
$function$;

notify pgrst, 'reload schema';
commit;
