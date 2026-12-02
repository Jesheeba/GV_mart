-- ROLLBACK for 20270129100100_service_to_sale.sql. Restores create_sale (81a35e23…), refresh_operational_alerts
-- (5b058644…), wa_identify_customer (99647e90…), delete_my_address (db53d9e1…) from their live definitions; drops the
-- RPCs, trigger and columns. Run only while no ticket is 'converted' (reopen them first): the enum value stays
-- (Postgres can't drop it).
begin;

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
    if v_gift is not null and (v_combined_subtotal - v_gift_excluded_amount) >= v_gift.threshold_amount then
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

  return jsonb_build_object(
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

CREATE OR REPLACE FUNCTION public.refresh_operational_alerts(p_org_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_staff() then
    raise exception 'refresh_operational_alerts: only master, operation_admin, or sales_admin may run this';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'refresh_operational_alerts: org mismatch';
  end if;

  -- Open tickets whose SLA has already lapsed.
  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select
    t.org_id, 'operation_admin', 'sla_breach', 'SLA breached',
    format('Ticket %s missed its SLA (was due %s).', t.id, to_char(t.sla_due_at, 'DD Mon HH24:MI')),
    t.id
  from public.service_tickets t
  where t.org_id = p_org_id
    and t.status not in ('completed', 'cancelled')
    and t.sla_due_at is not null
    and t.sla_due_at < now()
    and not exists (
      select 1 from public.notifications n
      where n.org_id = p_org_id and n.type = 'sla_breach' and n.ref_id = t.id
    );

  -- Spare handovers still 'pending' (unsigned/unconfirmed) 24h+ after creation.
  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select
    h.org_id, 'operation_admin', 'handover_pending', 'Spare handover unsigned',
    format('Handover dated %s has been pending confirmation since %s.', h.date, to_char(h.created_at, 'DD Mon HH24:MI')),
    h.id
  from public.spare_handovers h
  where h.org_id = p_org_id
    and h.status = 'pending'
    and h.created_at < now() - interval '24 hours'
    and not exists (
      select 1 from public.notifications n
      where n.org_id = p_org_id and n.type = 'handover_pending' and n.ref_id = h.id
    );
end;
$function$;

CREATE OR REPLACE FUNCTION public.wa_identify_customer(p_org_id uuid, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_phone text;
  v_customer customers;
  v_products jsonb;
  v_uncovered_products jsonb;
  v_open_ticket jsonb;
  v_last_service jsonb;
begin
  v_phone := public._wa_normalize_phone(p_phone);
  if v_phone is null then
    raise exception 'wa_identify_customer: % is not a resolvable phone number', p_phone;
  end if;

  select * into v_customer from public.customers where org_id = p_org_id and mobile = v_phone limit 1;

  if v_customer.id is null then
    return jsonb_build_object('found', false, 'phone', v_phone);
  end if;

  select coalesce(jsonb_agg(x order by x.expiry_date desc), '[]'::jsonb) into v_products
  from (
    select distinct on (raw.product_id) raw.product_id, raw.product_name, raw.coverage, raw.amc_status, raw.expiry_date
    from (
      select p.id as product_id, p.name as product_name, 'amc' as coverage, ac.status as amc_status, ac.expiry_date
      from public.amc_contracts ac join public.products p on p.id = ac.product_id
      where ac.org_id = p_org_id and ac.customer_id = v_customer.id
      union all
      select p.id as product_id, p.name as product_name, 'warranty' as coverage, null as amc_status, w.expiry_date
      from public.warranties w join public.products p on p.id = w.product_id
      where w.org_id = p_org_id and w.customer_id = v_customer.id
    ) raw
    order by raw.product_id, (raw.coverage = 'amc') desc, raw.expiry_date desc
  ) x;

  select coalesce(jsonb_agg(x order by x.product_name), '[]'::jsonb) into v_uncovered_products
  from (
    select distinct p.id as product_id, p.name as product_name
    from public.invoice_items ii
    join public.invoices inv on inv.id = ii.invoice_id
    join public.products p on p.id = ii.item_id and ii.item_type = 'product'
    where inv.org_id = p_org_id and inv.customer_id = v_customer.id
      and not exists (
        select 1 from public.amc_contracts ac
        where ac.org_id = p_org_id and ac.customer_id = v_customer.id and ac.product_id = p.id
      )
  ) x;

  select to_jsonb(t) into v_open_ticket
  from (
    select id, status, name_of_complaint, type, created_at
    from public.service_tickets
    where org_id = p_org_id and customer_id = v_customer.id and status not in ('completed', 'cancelled')
    order by created_at desc
    limit 1
  ) t;

  select to_jsonb(t) into v_last_service
  from (
    select id, name_of_complaint, type, updated_at
    from public.service_tickets
    where org_id = p_org_id and customer_id = v_customer.id and status = 'completed'
    order by updated_at desc
    limit 1
  ) t;

  return jsonb_build_object(
    'found', true,
    'customer_id', v_customer.id,
    'name', v_customer.name,
    'phone', v_phone,
    'phone_verified', v_customer.phone_verified,
    'products', v_products,
    'products_without_amc', v_uncovered_products,
    'open_ticket', v_open_ticket,
    'last_service', v_last_service
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.delete_my_address(p_address_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_customer_id uuid;
  v_address addresses;
begin
  v_customer_id := public.current_customer_id();
  if v_customer_id is null then
    raise exception 'delete_my_address: caller is not a customer';
  end if;

  select * into v_address from public.addresses where id = p_address_id and customer_id = v_customer_id;
  if v_address.id is null then
    raise exception 'delete_my_address: address not found';
  end if;

  if v_address.is_primary then
    raise exception 'delete_my_address: set another address as default before deleting this one';
  end if;

  if exists (
    select 1 from public.service_tickets
    where address_id = p_address_id and status not in ('completed', 'cancelled')
  ) then
    raise exception 'delete_my_address: this address is linked to an active booking and cannot be deleted';
  end if;

  delete from public.addresses where id = p_address_id;
end;
$function$;

drop trigger if exists zz_replacement_lead_lost on public.leads;
drop function if exists public._trg_replacement_lead_lost();
drop function if exists public.reopen_converted_ticket(uuid);
drop function if exists public.convert_ticket_to_sale(uuid, text, uuid, text, text, text);
drop index if exists public.leads_source_ticket_idx;
alter table public.leads drop column if exists source_ticket_id;
alter table public.service_tickets drop constraint if exists service_tickets_old_unit_handover_chk;
alter table public.service_tickets drop constraint if exists service_tickets_conversion_reason_chk;
alter table public.service_tickets
  drop column if exists replacement_invoice_id, drop column if exists replacement_lead_id, drop column if exists old_unit_photo_path,
  drop column if exists old_unit_handover, drop column if exists conversion_note, drop column if exists conversion_reason,
  drop column if exists converted_by, drop column if exists converted_at;

notify pgrst, 'reload schema';

commit;
