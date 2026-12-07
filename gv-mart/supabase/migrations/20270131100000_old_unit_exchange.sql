-- old-unit exchange, phase B (2026-12-04, owner). build-docs/features/old-unit-exchange.md.
-- 1. settings.max_exchange_percent (default 30); invoices.exchange_value; trade_ins (one per sale MVP). trade_ins links to
--    tickets WITHOUT foreign keys (two ticket links would make PostgREST embeds ambiguous — 2026-12-02 PGRST201 lesson).
-- 2. create_sale (live md5 991b43d4…): p_cart.exchange {description, serial, condition, value} -> after GST, taken off the
--    product bill; cap for non-masters; trade_in awaiting collection, linked to the delivery ticket (if any) and to the
--    service ticket the replacement lead came from (if any). Same signature, grants kept.
-- 3. record_old_unit_collection: delivery technician (assigned) or office staff records Collected (photo optional) or
--    Customer kept it (reason required -> master notified).
-- 4. A delivery ticket can't be completed while its old unit is still awaiting collection.
-- GST: owner D4 default, accountant to confirm before this goes live.
begin;

alter table public.settings add column if not exists max_exchange_percent numeric(5, 2) not null default 30;
alter table public.settings drop constraint if exists settings_max_exchange_percent_chk;
alter table public.settings add constraint settings_max_exchange_percent_chk check (max_exchange_percent between 0 and 100);

alter table public.invoices add column if not exists exchange_value numeric(12, 2) not null default 0;
alter table public.invoices drop constraint if exists invoices_exchange_value_nonneg;
alter table public.invoices add constraint invoices_exchange_value_nonneg check (exchange_value >= 0);

create table if not exists public.trade_ins (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_id uuid references public.customers (id) on delete set null,
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  source_ticket_id uuid,   -- service ticket the replacement came from (no FK, see header)
  delivery_ticket_id uuid, -- delivery job that collects it (no FK, see header)
  description text not null check (length(description) between 1 and 200),
  serial text check (serial is null or length(serial) <= 60),
  condition text not null check (condition in ('working', 'not_working', 'parts_only')),
  value numeric(12, 2) not null check (value > 0),
  status text not null default 'awaiting_collection' check (status in ('awaiting_collection', 'collected', 'kept_by_customer')),
  collected_by uuid references public.profiles (id) on delete set null,
  collected_at timestamptz,
  photo_path text,
  kept_reason text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint trade_ins_decided check ((status = 'awaiting_collection') = (collected_at is null)),
  constraint trade_ins_kept_reason check (status <> 'kept_by_customer' or nullif(btrim(kept_reason), '') is not null)
);
create unique index if not exists trade_ins_invoice_uidx on public.trade_ins (invoice_id);
create index if not exists trade_ins_delivery_ticket_idx on public.trade_ins (delivery_ticket_id) where delivery_ticket_id is not null;
create index if not exists trade_ins_org_status_idx on public.trade_ins (org_id, status);

alter table public.trade_ins enable row level security;
revoke all on public.trade_ins from public, anon, authenticated;
grant select on public.trade_ins to authenticated;
drop policy if exists trade_ins_select_staff on public.trade_ins;
create policy trade_ins_select_staff on public.trade_ins
  for select to authenticated
  using (org_id = public.current_org_id() and public.is_staff());
-- the delivery technician reads the trade-in of a job assigned to them (the "Collect old unit" step)
drop policy if exists trade_ins_select_delivery_technician on public.trade_ins;
create policy trade_ins_select_delivery_technician on public.trade_ins
  for select to authenticated
  using (delivery_ticket_id is not null and exists (
    select 1 from public.appointments a
     where a.ticket_id = trade_ins.delivery_ticket_id and a.technician_id = public.current_technician_id()));

create or replace function public.record_old_unit_collection(p_trade_in_id uuid, p_collected boolean, p_photo_path text default null, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.trade_ins;
  v_tech uuid := public.current_technician_id();
  v_staff boolean := coalesce(public.is_sales_staff(), false) or coalesce(public.is_ops_staff(), false);
begin
  select * into v from public.trade_ins where id = p_trade_in_id for update;
  if v.id is null or v.org_id is distinct from public.current_org_id() then
    raise exception 'record_old_unit_collection: old unit not found';
  end if;
  if not v_staff then
    if v_tech is null or v.delivery_ticket_id is null or not exists (
         select 1 from public.appointments a
          where a.ticket_id = v.delivery_ticket_id and a.technician_id = v_tech and a.status in ('scheduled', 'in_progress')) then
      raise exception 'record_old_unit_collection: only the delivery technician or office staff can record this';
    end if;
  end if;
  if v.status <> 'awaiting_collection' then
    raise exception 'record_old_unit_collection: already recorded as %', v.status;
  end if;
  if p_collected is null then
    raise exception 'record_old_unit_collection: choose collected or kept by the customer';
  end if;
  if p_collected then
    update public.trade_ins
       set status = 'collected', collected_by = auth.uid(), collected_at = now(), photo_path = nullif(btrim(p_photo_path), '')
     where id = v.id;
  else
    if nullif(btrim(p_reason), '') is null then
      raise exception 'record_old_unit_collection: give the reason the customer kept it';
    end if;
    update public.trade_ins
       set status = 'kept_by_customer', collected_by = auth.uid(), collected_at = now(), kept_reason = btrim(p_reason)
     where id = v.id;
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    values (v.org_id, 'master', 'old_unit_kept', 'Customer kept the exchanged old unit',
            format('The exchange of %s was already given on bill %s, but the customer kept the unit: %s. Recover it or bill the difference.',
                   to_char(v.value, 'FM999999999990.00'), upper(left(v.invoice_id::text, 8)), btrim(p_reason)), v.invoice_id);
  end if;
end;
$$;
revoke all on function public.record_old_unit_collection(uuid, boolean, text, text) from public, anon;
grant execute on function public.record_old_unit_collection(uuid, boolean, text, text) to authenticated;

create or replace function public._trg_delivery_needs_old_unit_decision()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status::text = 'completed' and old.status is distinct from new.status
     and exists (select 1 from public.trade_ins t where t.delivery_ticket_id = new.id and t.status = 'awaiting_collection') then
    raise exception 'service_tickets: record the old unit (collected or kept by the customer) before finishing this delivery';
  end if;
  return new;
end;
$$;
revoke all on function public._trg_delivery_needs_old_unit_decision() from public, anon, authenticated;
drop trigger if exists aa_delivery_needs_old_unit_decision on public.service_tickets;
create trigger aa_delivery_needs_old_unit_decision
  before update of status on public.service_tickets
  for each row execute function public._trg_delivery_needs_old_unit_decision();

CREATE OR REPLACE FUNCTION public.create_sale(p_org_id uuid, p_customer_id uuid, p_cart jsonb, p_quotation_id uuid DEFAULT NULL::uuid, p_redeem_points integer DEFAULT 0, p_referred_by_technician_id uuid DEFAULT NULL::uuid, p_amount_paid numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_settings settings;
  v_gst_inclusive boolean;
  -- exact-rupee-discount (2026-11-27): unbounded scale, so a % sent for a ₹ amount isn't rounded to 2 decimals.
  v_discount_percent numeric;
  v_payment_method payment_method;
  v_spare_invoice invoices;
  v_product_invoice invoices;
  v_amc_invoice invoices;
  v_primary_invoice_id uuid;
  v_combined_subtotal numeric(12, 2);
  v_gift_excluded_amount numeric(12, 2);
  v_gift_id uuid;
  v_gift gifts;
  v_approval_id uuid;
  v_item record;
  v_warranty_id uuid;
  v_ticket_id uuid;
  v_tech_id uuid;
  v_amc_product_id uuid;
  v_amc_plan_id uuid;
  v_amc_plan amc_plans;
  v_amc_discount numeric(12, 2);
  v_amc_gst numeric(12, 2);
  v_amc_total numeric(12, 2);
  v_amc_contract_id uuid;
  v_amc_expiry date;
  v_amc_interval_months integer;
  v_amc_total_visits integer;
  v_amc_visit_date date;
  v_amc_ticket_id uuid;
  v_amc_address_id uuid;
  v_ticket_ids uuid[] := '{}';
  v_warranty_ids uuid[] := '{}';
  v_has_amc boolean;
  v_redeem_points integer := 0;
  v_redeem_balance integer;
  v_redeem_amount numeric(12, 2) := 0;
  v_primary_invoice_total numeric(12, 2);
  v_warranty warranties;
  v_warranty_address_id uuid;
  v_warranty_total_visits integer;
  v_warranty_visit_date date;
  v_warranty_ticket_id uuid;
  v_amc_effective_price numeric(12, 2);
  v_lead_id uuid; -- FINDER CREDIT: source lead behind p_quotation_id, if any
  v_customer_name text; -- REFERRAL: only looked up if p_referred_by_technician_id is used
  v_combined_total numeric(12, 2); -- AMOUNT TRACKING: sum of every invoice's *current* total, after gift/redeem adjustments
  v_amount_paid_remaining numeric(12, 2);
  v_pay_invoice_id uuid;
  v_pay_invoice_total numeric(12, 2);
  v_pay_amount numeric(12, 2);
  -- sale-delivery (2026-12-01)
  v_delivery jsonb;
  v_has_delivery boolean;
  v_delivery_lines integer;
  v_delivery_install boolean;
  v_delivery_date date;
  v_delivery_time time;
  v_delivery_at timestamptz;
  v_delivery_address_id uuid;
  v_delivery_charge numeric(12, 2) := 0;
  v_delivery_desc text;
  v_delivery_names text;
  v_delivery_product_id uuid;
  v_delivery_ticket_id uuid;
  v_primary_address_id uuid;
  v_customer_gst text;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_p_subtotal numeric(12, 2);
  v_p_discount numeric(12, 2);
  v_p_gst numeric(12, 2);
  v_p_total numeric(12, 2);
  -- payment-followup (2026-12-01)
  v_followup_date date;
  v_balance numeric(12, 2);
  v_creator_role text;
  v_followup_master uuid;
  v_followup_customer text;
  v_followup_title text;
  v_lead_from_cart boolean := false;
  -- old-unit exchange (2026-12-04)
  v_exchange jsonb;
  v_ex_desc text;
  v_ex_serial text;
  v_ex_condition text;
  v_ex_value numeric(12, 2);
  v_ex_base numeric(12, 2);
  v_ex_pct numeric;
  v_ex_left numeric(12, 2);
  v_trade_in_id uuid; -- service-to-sale (2026-12-02): sale started from a lead (e.g. a replacement lead)
begin
  if not public.is_sales_staff() then
    raise exception 'create_sale: only master or sales_admin may create a sale';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'create_sale: org mismatch';
  end if;
  if not exists (select 1 from public.customers where id = p_customer_id and org_id = p_org_id) then
    raise exception 'create_sale: customer % not found in org %', p_customer_id, p_org_id;
  end if;

  if p_quotation_id is not null then
    -- quotation-edit-discount: only an open quotation converts, and the sale bills its quoted prices.
    if not exists (select 1 from public.quotations where id = p_quotation_id and org_id = p_org_id and status = 'open') then
      raise exception 'create_sale: quotation % is not open', p_quotation_id;
    end if;
    select lead_id into v_lead_id from public.quotations where id = p_quotation_id and org_id = p_org_id;
  end if;

  -- service-to-sale (2026-12-02): "Start sale" from a lead links the sale to it (lead Won, finder credit), like a quotation does
  if v_lead_id is null and nullif(p_cart ->> 'lead_id', '') is not null then
    select id into v_lead_id from public.leads
     where id = (p_cart ->> 'lead_id')::uuid and org_id = p_org_id and customer_id = p_customer_id and status::text not in ('won', 'lost');
    if v_lead_id is null then
      raise exception 'create_sale: lead % is not an open lead of this customer', p_cart ->> 'lead_id';
    end if;
    v_lead_from_cart := true;
  end if;

  if v_lead_id is null and p_referred_by_technician_id is not null
     and exists (select 1 from public.technicians where id = p_referred_by_technician_id and org_id = p_org_id) then
    select name into v_customer_name from public.customers where id = p_customer_id;
    insert into public.leads (org_id, customer_id, name, source, status, owner_id)
    values (p_org_id, p_customer_id, coalesce(v_customer_name, 'Sales customer'), 'referral', 'won', p_referred_by_technician_id)
    returning id into v_lead_id;

    insert into public.lead_activities (org_id, lead_id, type, note)
    values (p_org_id, v_lead_id, 'converted', 'Walk-in sale, referred by technician');
  end if;

  v_has_amc := p_cart -> 'amc' is not null and p_cart -> 'amc' <> 'null'::jsonb;
  if coalesce(jsonb_array_length(p_cart -> 'spare_items'), 0) = 0
     and coalesce(jsonb_array_length(p_cart -> 'product_items'), 0) = 0
     and not v_has_amc then
    raise exception 'create_sale: cart is empty';
  end if;

  select * into v_settings from public.settings where org_id = p_org_id;
  if v_settings is null then
    raise exception 'create_sale: no settings row for org %', p_org_id;
  end if;

  v_discount_percent := coalesce((p_cart ->> 'discount_percent')::numeric, 0);
  if v_discount_percent < 0 then
    raise exception 'create_sale: discount cannot be negative';
  end if;
  v_gst_inclusive := coalesce((p_cart ->> 'gst_inclusive')::boolean, v_settings.prices_include_gst, false);

  if v_discount_percent > v_settings.discount_admin_max then
    raise exception 'create_sale: discount % exceeds the admin limit of %', v_discount_percent, v_settings.discount_admin_max;
  end if;

  v_payment_method := nullif(p_cart ->> 'payment_method', '')::payment_method;
  if v_payment_method is null then
    raise exception 'create_sale: payment_method is required';
  end if;
  if v_payment_method = 'transfer'
     and (nullif(p_cart ->> 'txn_id', '') is null or nullif(p_cart ->> 'payment_description', '') is null) then
    raise exception 'create_sale: bank transfer requires a transaction ID and description';
  end if;

  v_redeem_points := coalesce(p_redeem_points, 0);
  if v_redeem_points < 0 then
    raise exception 'create_sale: redeem points cannot be negative';
  end if;
  if v_redeem_points > 0 then
    select coalesce(sum(points), 0) into v_redeem_balance
    from public.referral_points
    where customer_id = p_customer_id and org_id = p_org_id;

    if v_redeem_points > v_redeem_balance then
      raise exception 'create_sale: cannot redeem % referral points — customer % has a balance of only %', v_redeem_points, p_customer_id, v_redeem_balance;
    end if;

    v_redeem_amount := round(v_redeem_points * v_settings.referral_point_value, 2);
  end if;

  -- sale-delivery (2026-12-01): products ticked for delivery need one delivery block (date, time, address, charge, description).
  v_delivery := p_cart -> 'delivery';
  v_has_delivery := v_delivery is not null and v_delivery <> 'null'::jsonb;
  select count(*), coalesce(bool_or(coalesce(x.installation, false)), false)
    into v_delivery_lines, v_delivery_install
    from jsonb_to_recordset(coalesce(p_cart -> 'product_items', '[]'::jsonb)) as x(item_id uuid, delivery boolean, installation boolean)
   where coalesce(x.delivery, false);
  if v_delivery_lines > 0 and not v_has_delivery then
    raise exception 'create_sale: delivery details are required for the products marked for delivery';
  end if;
  if v_has_delivery and v_delivery_lines = 0 then
    raise exception 'create_sale: delivery details were sent but no product is marked for delivery';
  end if;
  if v_has_delivery then
    v_delivery_date := nullif(v_delivery ->> 'date', '')::date;
    v_delivery_time := nullif(v_delivery ->> 'time', '')::time;
    if v_delivery_date is null or v_delivery_time is null then
      raise exception 'create_sale: delivery date and time are required';
    end if;
    if v_delivery_date < v_today then
      raise exception 'create_sale: delivery date % is in the past', v_delivery_date;
    end if;
    -- a time already gone today means "as soon as possible"
    v_delivery_at := greatest((v_delivery_date + v_delivery_time) at time zone 'Asia/Kolkata', now());
    v_delivery_address_id := nullif(v_delivery ->> 'address_id', '')::uuid;
    if v_delivery_address_id is null
       or not exists (select 1 from public.addresses where id = v_delivery_address_id and customer_id = p_customer_id and org_id = p_org_id) then
      raise exception 'create_sale: delivery address must be one of this customer''s addresses';
    end if;
    v_delivery_charge := coalesce(nullif(v_delivery ->> 'charge', '')::numeric, 0);
    if v_delivery_charge < 0 or v_delivery_charge > 100000 then
      raise exception 'create_sale: delivery charge must be between 0 and 100000';
    end if;
    v_delivery_charge := round(v_delivery_charge, 2);
    v_delivery_desc := nullif(btrim(v_delivery ->> 'description'), '');
    if length(v_delivery_desc) > 500 then
      raise exception 'create_sale: delivery description is too long (max 500 characters)';
    end if;
  end if;

  v_customer_gst := nullif(upper(btrim(p_cart ->> 'customer_gst_no')), '');
  if v_customer_gst is not null and v_customer_gst !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
    raise exception 'create_sale: customer GST number % is not a valid GSTIN', v_customer_gst;
  end if;

  select a.id into v_primary_address_id from public.addresses a where a.customer_id = p_customer_id and a.is_primary = true limit 1;

  -- payment-followup (2026-12-01): a part-paid bill needs a follow-up date (checked once payments are allocated, below)
  v_followup_date := nullif(p_cart ->> 'payment_followup_date', '')::date;
  if v_followup_date is not null and v_followup_date < v_today then
    raise exception 'create_sale: payment follow-up date % is in the past', v_followup_date;
  end if;

  v_spare_invoice := public._sale_create_line_invoice(
    p_org_id, p_customer_id, 'spare', p_cart -> 'spare_items', v_discount_percent, case when coalesce((p_cart ->> 'no_gst')::boolean, false) then 0 else v_settings.gst_rate end,
    v_payment_method, p_cart ->> 'txn_id', p_cart ->> 'payment_description', null, v_gst_inclusive, p_quotation_id
  );

  v_product_invoice := public._sale_create_line_invoice(
    p_org_id, p_customer_id, 'product', p_cart -> 'product_items', v_discount_percent, case when coalesce((p_cart ->> 'no_gst')::boolean, false) then 0 else v_settings.gst_rate end,
    v_payment_method, p_cart ->> 'txn_id', p_cart ->> 'payment_description', null, v_gst_inclusive, p_quotation_id
  );

  -- sale-delivery: the charge is billed on the product invoice; owner chose discount AND GST apply to it, so the
  -- invoice is re-totalled exactly as _sale_create_line_invoice does, over subtotal + charge.
  if v_has_delivery and v_product_invoice.id is not null then
    v_p_subtotal := v_product_invoice.subtotal + v_delivery_charge;
    v_p_discount := round(v_p_subtotal * v_discount_percent / 100, 2);
    v_p_gst := public._gst_amount(v_p_subtotal - v_p_discount,
      case when coalesce((p_cart ->> 'no_gst')::boolean, false) then 0 else v_settings.gst_rate end, v_gst_inclusive);
    v_p_total := v_p_subtotal - v_p_discount + case when v_gst_inclusive then 0 else v_p_gst end;
    update public.invoices
       set subtotal = v_p_subtotal, discount = v_p_discount, gst = v_p_gst, total = v_p_total,
           amount_paid = v_p_total, payment_status = public._derive_payment_status(v_p_total, v_p_total),
           delivery_charge = v_delivery_charge
     where id = v_product_invoice.id
    returning * into v_product_invoice;
  end if;

  if v_product_invoice.id is not null then
    for v_item in
      select * from jsonb_to_recordset(p_cart -> 'product_items')
        as x(item_id uuid, qty integer, warranty boolean, warranty_months integer, installation boolean, delivery boolean)
    loop
      if coalesce(v_item.warranty, false) then
        insert into public.warranties (org_id, customer_id, product_id, start_date, expiry_date, invoice_id)
        select p_org_id, p_customer_id, v_item.item_id, (now() at time zone 'Asia/Kolkata')::date,
               (now() at time zone 'Asia/Kolkata')::date + (coalesce(v_item.warranty_months, p.warranty_months) || ' months')::interval,
               v_product_invoice.id
        from public.products p where p.id = v_item.item_id
        returning id into v_warranty_id;
        v_warranty_ids := array_append(v_warranty_ids, v_warranty_id);

        insert into public.notifications (org_id, role, type, title, body, ref_id)
        values (
          p_org_id, 'operation_admin', 'warranty_registered', 'Warranty registered',
          format('A warranty was registered from invoice %s.', v_product_invoice.id), v_warranty_id
        );

        select * into v_warranty from public.warranties where id = v_warranty_id;
        select a.id into v_warranty_address_id from public.addresses a
        where a.customer_id = p_customer_id and a.is_primary = true limit 1;

        v_warranty_total_visits := floor(
          (extract(year from age(v_warranty.expiry_date, v_warranty.start_date)) * 12
            + extract(month from age(v_warranty.expiry_date, v_warranty.start_date))) / 3.0
        )::integer;

        v_warranty_visit_date := v_warranty.start_date;
        for i in 1..v_warranty_total_visits loop
          v_warranty_visit_date := v_warranty.start_date + make_interval(months => 3 * i);
          exit when v_warranty_visit_date > v_warranty.expiry_date;
          v_warranty_visit_date := public._visit_working_day(p_org_id, v_warranty_visit_date);

          insert into public.service_tickets (
            org_id, customer_id, address_id, product_id, name_of_complaint, nature_of_complaint,
            type, priority, status, channel, lead_id, warranty_id
          ) values (
            p_org_id, p_customer_id, v_warranty_address_id, v_item.item_id,
            format('Warranty scheduled service %s of %s', i, v_warranty_total_visits), 'Warranty scheduled service',
            'warranty', 'normal', 'open', 'walk_in', v_lead_id, v_warranty_id -- FINDER CREDIT
          )
          returning id into v_warranty_ticket_id;
          v_ticket_ids := array_append(v_ticket_ids, v_warranty_ticket_id);

          insert into public.appointments (org_id, ticket_id, mode, scheduled_at, available_from, available_to, status)
    values (p_org_id, v_warranty_ticket_id, 'datetime', public._visit_start_ts(p_org_id, v_warranty_visit_date), public._visit_window_from(p_org_id), public._visit_window_to(p_org_id), 'scheduled');

          perform public._auto_assign_ticket_internal(v_warranty_ticket_id, p_org_id, p_skip_rating_logic => true);

          if i = 1 then
            update public.warranties set next_service_date = v_warranty_visit_date where id = v_warranty_id;
          end if;
        end loop;
      end if;

      -- sale-delivery: a delivered product's installation is done on the delivery trip (one combined ticket, below).
      -- Installation-only tickets now carry the customer's primary address (was null).
      if coalesce(v_item.installation, false) and not coalesce(v_item.delivery, false) then
        insert into public.service_tickets (
          org_id, customer_id, address_id, product_id, brand_id, model_id,
          name_of_complaint, nature_of_complaint, type, priority, status, channel, invoice_id, lead_id
        )
        select p_org_id, p_customer_id, v_primary_address_id, v_item.item_id, p.brand_id, p.model_id,
               'Installation', 'New product installation', 'installation', 'normal', 'open', 'walk_in', v_product_invoice.id, v_lead_id -- FINDER CREDIT
        from public.products p where p.id = v_item.item_id
        returning id into v_ticket_id;
        v_ticket_ids := array_append(v_ticket_ids, v_ticket_id);

        select t.id into v_tech_id
        from public.technicians t
        where t.org_id = p_org_id and t.is_active = true
          and exists (
            select 1 from public.attendance a
            where a.technician_id = t.id and a.org_id = p_org_id and a.date = (now() at time zone 'Asia/Kolkata')::date
              and a.check_in_at is not null and a.check_out_at is null
          )
          and not public._tech_busy_at(t.id, null, null, null)
        order by t.created_at
        for update skip locked
        limit 1;

        if v_tech_id is not null then
          insert into public.appointments (org_id, ticket_id, technician_id, mode, status)
          values (p_org_id, v_ticket_id, v_tech_id, 'always', 'scheduled');
          update public.service_tickets set status = 'assigned' where id = v_ticket_id;
        else
          insert into public.notifications (org_id, role, type, title, body, ref_id)
          values (
            p_org_id, 'operation_admin', 'installation_unassigned', 'Installation needs manual assignment',
            'No on-duty technician is free right now — assign this installation manually.', v_ticket_id
          );
        end if;
      end if;
    end loop;
  end if;

  -- sale-delivery: ONE ticket per sale for every delivered product, at the chosen date/time and address. It is an
  -- installation ticket (includes_delivery) when any delivered product also needs installation, else type delivery.
  -- Today: assigned now by the engine. Later: open until that day (check-in backlog + assign_due_deliveries).
  if v_has_delivery then
    select string_agg(p.name || ' x' || x.qty, ', ' order by p.name), (array_agg(x.item_id order by p.name))[1]
      into v_delivery_names, v_delivery_product_id
      from jsonb_to_recordset(p_cart -> 'product_items') as x(item_id uuid, qty integer, delivery boolean)
      join public.products p on p.id = x.item_id and p.org_id = p_org_id
     where coalesce(x.delivery, false);

    insert into public.service_tickets (
      org_id, customer_id, address_id, product_id, brand_id, model_id,
      name_of_complaint, nature_of_complaint, type, priority, status, channel, invoice_id, lead_id,
      includes_delivery, delivery_description
    )
    select p_org_id, p_customer_id, v_delivery_address_id, p.id, p.brand_id, p.model_id,
           case when v_delivery_install then 'Delivery + Installation' else 'Delivery' end,
           'Pick up at office and deliver: ' || v_delivery_names || coalesce(E'\n' || v_delivery_desc, ''),
           (case when v_delivery_install then 'installation' else 'delivery' end)::public.ticket_type,
           'normal', 'open', 'walk_in', v_product_invoice.id, v_lead_id, true, v_delivery_desc
      from public.products p where p.id = v_delivery_product_id
    returning id into v_delivery_ticket_id;
    v_ticket_ids := array_append(v_ticket_ids, v_delivery_ticket_id);

    insert into public.appointments (org_id, ticket_id, mode, scheduled_at, status)
    values (p_org_id, v_delivery_ticket_id, 'datetime', v_delivery_at, 'scheduled');

    if v_delivery_date = v_today then
      perform public._auto_assign_ticket_internal(v_delivery_ticket_id, p_org_id, p_skip_rating_logic => true);
    end if;
  end if;

  if v_has_amc then
    v_amc_product_id := (p_cart -> 'amc' ->> 'product_id')::uuid;
    v_amc_plan_id := (p_cart -> 'amc' ->> 'plan_id')::uuid;

    if not exists (select 1 from public.products where id = v_amc_product_id and org_id = p_org_id and category = 'ro') then
      raise exception 'create_sale: AMC add-on is only available on RO products';
    end if;

    select * into v_amc_plan from public.amc_plans where id = v_amc_plan_id and org_id = p_org_id;
    if v_amc_plan is null then
      raise exception 'create_sale: AMC plan % not found', v_amc_plan_id;
    end if;

    v_amc_effective_price := coalesce(v_amc_plan.price_per_year * v_amc_plan.years, v_amc_plan.price);

    v_amc_discount := round(v_amc_effective_price * v_discount_percent / 100, 2);
    v_amc_gst := public._gst_amount(v_amc_effective_price - v_amc_discount, case when coalesce((p_cart ->> 'no_gst')::boolean, false) then 0 else v_settings.gst_rate end, v_gst_inclusive);
    v_amc_total := v_amc_effective_price - v_amc_discount + case when v_gst_inclusive then 0 else v_amc_gst end;

    insert into public.invoices (
      org_id, customer_id, type, subtotal, discount, gst, total, gst_inclusive,
      payment_method, txn_id, payment_description, payment_status, amount_paid, sold_by
    ) values (
      p_org_id, p_customer_id, 'amc', v_amc_effective_price, v_amc_discount, v_amc_gst, v_amc_total, v_gst_inclusive,
      v_payment_method, p_cart ->> 'txn_id', p_cart ->> 'payment_description', 'paid', v_amc_total, auth.uid()
    ) returning * into v_amc_invoice;

    v_amc_expiry := (now() at time zone 'Asia/Kolkata')::date + (v_amc_plan.years || ' years')::interval;
    v_amc_interval_months := greatest(1, round(12.0 / v_amc_plan.visits_per_year)::integer);
    v_amc_total_visits := v_amc_plan.years * v_amc_plan.visits_per_year;

    insert into public.amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status, next_service_date, invoice_id)
    values (
      p_org_id, p_customer_id, v_amc_product_id, v_amc_plan_id, (now() at time zone 'Asia/Kolkata')::date,
      v_amc_expiry, 'active',
      (now() at time zone 'Asia/Kolkata')::date + make_interval(months => v_amc_interval_months),
      v_amc_invoice.id
    )
    returning id into v_amc_contract_id;

    if v_amc_plan.gift_id is not null then
      insert into public.gift_logs (org_id, invoice_id, gift_id) values (p_org_id, v_amc_invoice.id, v_amc_plan.gift_id);
    end if;

    select a.id into v_amc_address_id from public.addresses a where a.customer_id = p_customer_id and a.is_primary = true limit 1;

    v_ticket_ids := v_ticket_ids || public._schedule_amc_visits(p_org_id, p_customer_id, v_amc_contract_id, v_amc_product_id, v_amc_plan.name,
      v_amc_plan.visits_per_year, v_amc_total_visits, (now() at time zone 'Asia/Kolkata')::date, v_amc_expiry, v_amc_address_id, v_lead_id, 'walk_in');
  end if;

  v_primary_invoice_id := coalesce(v_product_invoice.id, v_spare_invoice.id, v_amc_invoice.id);
  -- sale-delivery: the delivery charge never counts towards a gift threshold
  v_combined_subtotal := coalesce(v_product_invoice.subtotal, 0) - coalesce(v_product_invoice.delivery_charge, 0)
    + coalesce(v_spare_invoice.subtotal, 0) + coalesce(v_amc_invoice.subtotal, 0);

  v_gift_excluded_amount := 0;
  if v_product_invoice.id is not null then
    select coalesce(sum(p.price * x.qty), 0) into v_gift_excluded_amount
    from jsonb_to_recordset(p_cart -> 'product_items') as x(item_id uuid, qty integer, warranty boolean, warranty_months integer, installation boolean)
    join public.products p on p.id = x.item_id and p.org_id = p_org_id
    where exists (
      select 1 from public.gift_exclusion_products gep
      where gep.org_id = p_org_id and gep.product_id = x.item_id and gep.is_active = true
    );
  end if;

  v_gift_id := nullif(p_cart ->> 'gift_id', '')::uuid;
  if v_gift_id is not null and v_primary_invoice_id is not null then
    select * into v_gift from public.gifts where id = v_gift_id and org_id = p_org_id;
    -- 2026-12-02 fix: `v_gift is not null` is only true when EVERY column of the gift row is set, so a gift without a
    -- cost price (or any empty column) was silently never given. Test the key instead.
    if v_gift.id is not null and (v_combined_subtotal - v_gift_excluded_amount) >= v_gift.threshold_amount then
      update public.invoices set gift_id = v_gift_id where id = v_primary_invoice_id;
      insert into public.gift_logs (org_id, invoice_id, gift_id) values (p_org_id, v_primary_invoice_id, v_gift_id);
    end if;
  end if;

  if v_redeem_points > 0 then
    if v_primary_invoice_id is null then
      raise exception 'create_sale: cannot redeem referral points — the cart produced no invoice to apply them to';
    end if;

    select total into v_primary_invoice_total from public.invoices where id = v_primary_invoice_id;
    v_redeem_amount := least(v_redeem_amount, v_primary_invoice_total);

    update public.invoices set total = total - v_redeem_amount where id = v_primary_invoice_id;

    insert into public.referral_points (org_id, customer_id, points, reason, ref_id)
    values (p_org_id, p_customer_id, -v_redeem_points, 'redeemed_on_sale', v_primary_invoice_id);
  end if;

  -- old-unit exchange (2026-12-04, owner): the customer's old unit is taken as part payment. GST stays on the full
  -- new-product price; the exchange value comes off the product bill after tax (same place as points redemption).
  -- Sales staff are capped at settings.max_exchange_percent of that bill; a master may go above. The unit is collected
  -- on the delivery trip (or at the counter) and recorded with record_old_unit_collection.
  v_exchange := p_cart -> 'exchange';
  if v_exchange is not null and v_exchange <> 'null'::jsonb then
    if v_product_invoice.id is null then
      raise exception 'create_sale: an old-unit exchange needs a product on the bill';
    end if;
    v_ex_desc := nullif(btrim(v_exchange ->> 'description'), '');
    v_ex_serial := nullif(btrim(v_exchange ->> 'serial'), '');
    v_ex_condition := v_exchange ->> 'condition';
    v_ex_value := round(coalesce(nullif(v_exchange ->> 'value', '')::numeric, 0), 2);
    if v_ex_desc is null or length(v_ex_desc) > 200 then
      raise exception 'create_sale: describe the old unit (brand / model, max 200 characters)';
    end if;
    if length(v_ex_serial) > 60 then
      raise exception 'create_sale: old unit serial is too long (max 60 characters)';
    end if;
    if v_ex_condition is null or v_ex_condition not in ('working', 'not_working', 'parts_only') then
      raise exception 'create_sale: pick the old unit''s condition';
    end if;
    if v_ex_value <= 0 then
      raise exception 'create_sale: exchange value must be more than 0';
    end if;
    v_ex_base := v_product_invoice.total;
    select coalesce(max_exchange_percent, 30) into v_ex_pct from public.settings where org_id = p_org_id;
    if not coalesce(public.is_master(), false) and v_ex_value > round(v_ex_base * v_ex_pct / 100, 2) then
      raise exception 'create_sale: exchange value % is above the % percent limit (max %) — a master can approve more',
        v_ex_value, v_ex_pct, round(v_ex_base * v_ex_pct / 100, 2);
    end if;
    select total into v_ex_left from public.invoices where id = v_product_invoice.id;
    if v_ex_value >= v_ex_left then
      raise exception 'create_sale: exchange value % must be less than the product bill (%)', v_ex_value, v_ex_left;
    end if;
    update public.invoices set total = total - v_ex_value, exchange_value = v_ex_value where id = v_product_invoice.id;
    insert into public.trade_ins (org_id, customer_id, invoice_id, source_ticket_id, delivery_ticket_id, description, serial, condition, value, created_by)
    values (p_org_id, p_customer_id, v_product_invoice.id,
            (select source_ticket_id from public.leads where id = v_lead_id), v_delivery_ticket_id,
            v_ex_desc, v_ex_serial, v_ex_condition, v_ex_value, auth.uid())
    returning id into v_trade_in_id;
  end if;

  v_combined_total := 0;
  for v_pay_invoice_id in
    select unnest(array_remove(array[v_spare_invoice.id, v_product_invoice.id, v_amc_invoice.id], null))
  loop
    select total into v_pay_invoice_total from public.invoices where id = v_pay_invoice_id;
    v_combined_total := v_combined_total + v_pay_invoice_total;
  end loop;

  v_amount_paid_remaining := coalesce(p_amount_paid, v_combined_total);
  if v_amount_paid_remaining < 0 then
    raise exception 'create_sale: amount_paid cannot be negative';
  end if;
  if v_amount_paid_remaining > v_combined_total then
    raise exception 'create_sale: amount_paid (%) cannot exceed the combined invoice total (%)', v_amount_paid_remaining, v_combined_total;
  end if;

  for v_pay_invoice_id in
    select unnest(array_remove(array[v_spare_invoice.id, v_product_invoice.id, v_amc_invoice.id], null))
  loop
    select total into v_pay_invoice_total from public.invoices where id = v_pay_invoice_id;
    v_pay_amount := least(v_amount_paid_remaining, v_pay_invoice_total);
    update public.invoices
      set amount_paid = v_pay_amount,
          payment_status = public._derive_payment_status(v_pay_amount, v_pay_invoice_total)
      where id = v_pay_invoice_id;
    v_amount_paid_remaining := v_amount_paid_remaining - v_pay_amount;
  end loop;

  -- payment-followup (2026-12-01, owner): every bill of this sale still owed money gets a task due on the follow-up date,
  -- for the bill's creator and, when the creator isn't a master, for the master too (accounts owner, else oldest active
  -- master — same rule as the daily outstanding sync). They close themselves when the bill is paid (invoices trigger).
  for v_pay_invoice_id in
    select unnest(array_remove(array[v_spare_invoice.id, v_product_invoice.id, v_amc_invoice.id], null))
  loop
    select total - amount_paid into v_balance from public.invoices where id = v_pay_invoice_id;
    -- more than ₹1 owed: paise-level rounding between the screen preview and these totals never demands a follow-up
    if v_balance > 1 then
      if v_followup_date is null then
        raise exception 'create_sale: a payment follow-up date is required when the bill is not fully paid';
      end if;
      if v_followup_customer is null then
        select name into v_followup_customer from public.customers where id = p_customer_id;
        select role::text into v_creator_role from public.profiles where id = auth.uid();
        if v_creator_role is distinct from 'master' then
          select coalesce(s.default_accounts_owner_id,
                   (select p.id from public.profiles p
                     where p.org_id = p_org_id and p.role = 'master' and p.is_active order by p.created_at asc limit 1))
            into v_followup_master
            from public.settings s where s.org_id = p_org_id;
        end if;
      end if;
      v_followup_title := format('Collect %s from %s — bill %s',
        to_char(v_balance, 'FM999999999990.00'), coalesce(v_followup_customer, 'customer'), upper(left(v_pay_invoice_id::text, 8)));
      insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
      values (p_org_id, auth.uid(), auth.uid(), v_followup_title, v_followup_date, 'system', 'invoice_payment_followup', v_pay_invoice_id);
      if v_followup_master is not null and v_followup_master is distinct from auth.uid() then
        insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
        values (p_org_id, v_followup_master, auth.uid(), v_followup_title, v_followup_date, 'system', 'invoice_payment_followup', v_pay_invoice_id);
      end if;
    end if;
  end loop;

  if v_discount_percent > v_settings.discount_tech_max and v_primary_invoice_id is not null then
    insert into public.approvals (org_id, type, ref_id, requested_by, status)
    values (p_org_id, 'discount', v_primary_invoice_id, auth.uid(), 'pending')
    returning id into v_approval_id;
  end if;

  if p_quotation_id is not null then
    update public.quotations set status = 'converted' where id = p_quotation_id and org_id = p_org_id;

    if v_lead_id is not null then
      update public.leads set status = 'won', updated_at = now() where id = v_lead_id and org_id = p_org_id;
    end if;
  end if;

  -- sale-delivery: optional customer GSTIN, snapshotted on every bill of this sale and remembered on the customer
  if v_customer_gst is not null then
    update public.invoices set customer_gst_no = v_customer_gst
     where id in (v_spare_invoice.id, v_product_invoice.id, v_amc_invoice.id);
    update public.customers set gst_no = v_customer_gst where id = p_customer_id and org_id = p_org_id;
  end if;

  if v_lead_from_cart then
    update public.leads set status = 'won', updated_at = now() where id = v_lead_id and org_id = p_org_id;
  end if;
  -- a replacement sale shows on the service ticket it came from
  if v_lead_id is not null and v_primary_invoice_id is not null then
    update public.service_tickets set replacement_invoice_id = v_primary_invoice_id
     where replacement_lead_id = v_lead_id and org_id = p_org_id and replacement_invoice_id is null;
  end if;

  return jsonb_build_object(
    'trade_in_id', v_trade_in_id,
    'delivery_ticket_id', v_delivery_ticket_id,
    'spare_invoice_id', v_spare_invoice.id,
    'product_invoice_id', v_product_invoice.id,
    'amc_invoice_id', v_amc_invoice.id,
    'warranty_ids', to_jsonb(v_warranty_ids),
    'ticket_ids', to_jsonb(v_ticket_ids),
    'approval_id', v_approval_id,
    'redeemed_points', v_redeem_points,
    'redeemed_amount', v_redeem_amount
  );
end;
$function$;

notify pgrst, 'reload schema';

commit;
