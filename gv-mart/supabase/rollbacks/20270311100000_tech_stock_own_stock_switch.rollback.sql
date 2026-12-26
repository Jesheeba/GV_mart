-- Rollback for 20270311100000 tech-stock-own-stock-switch.
-- Restores the live create_service_invoice taken 2026-12-21 (md5 d6917f7b4a83336ffa7b162255e9c6a3) verbatim, then drops
-- installation_units_left, _installation_units_left, the service_tickets_source_invoice trigger + its function,
-- service_tickets.source_invoice_id and settings.technicians_own_stock_only (the switch value and the sale links are
-- lost; the old function ignores both). Bills, stock moves and alerts already written stay as they are.
-- ORDER: roll the app back FIRST (its Settings Inventory card saves technicians_own_stock_only and the technician app
-- calls installation_units_left), then run this file.
-- Run the restored function's md5 check afterwards: md5(pg_get_functiondef(...)) = 'd6917f7b4a83336ffa7b162255e9c6a3'.

CREATE OR REPLACE FUNCTION public.create_service_invoice(p_org_id uuid, p_visit_id uuid, p_service_charge numeric, p_discount_percent numeric, p_spares jsonb, p_payment_method payment_method, p_txn_id text, p_payment_description text, p_is_chargeable boolean, p_amount_paid numeric DEFAULT NULL::numeric, p_installations jsonb DEFAULT '[]'::jsonb, p_gst_inclusive boolean DEFAULT NULL::boolean, p_no_gst boolean DEFAULT NULL::boolean, p_payment_followup_date date DEFAULT NULL::date, p_custom_spares jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tech_id uuid;
  v_visit service_visits;
  v_ticket service_tickets;
  v_settings settings;
  v_subtotal numeric(12, 2) := 0;
  v_discount numeric(12, 2);
  v_gst numeric(12, 2);
  v_total numeric(12, 2);
  v_gst_inclusive boolean;
  v_amount_paid numeric(12, 2);
  -- F8 part payment on site
  v_fu_balance numeric(12, 2);
  v_fu_master uuid;
  v_fu_customer text;
  v_fu_title text;
  v_invoice invoices;
  v_item record;
  v_price numeric(12, 2);
  v_cost numeric(12, 2);
  v_line_discount numeric(12, 2);
  v_new_stock integer;
  v_movement_reason text;
  v_approval_id uuid;
  v_effective_charge numeric(12, 2);
  v_amc_plan_id uuid;
  v_is_spare_covered boolean;
  v_rental_contract rental_contracts;
  v_rental_plan rental_plans;
  v_rental_interval_months integer;
  v_rental_visit_date date;
  v_rental_ticket_id uuid;
  v_rental_address_id uuid;
  v_install record; -- INSTALLATION TRACKING
  v_credit_qty integer;
  v_custom record; -- technician-added spares
  v_custom_spare_id uuid;
  v_custom_count integer := 0;
  v_custom_total numeric(12, 2) := 0;
  v_replay_spares jsonb; -- 20270225100000: replay vs the bill on record
  v_replay_custom jsonb;
  v_replay_charge numeric(12, 2);
  v_replay_conflict boolean := false;
  v_replay_body text;
  v_rc_count bigint;
  v_rc_total numeric(12, 2);
  v_oc_count bigint;
  v_oc_total numeric(12, 2);
begin
  v_tech_id := public.current_technician_id();
  if v_tech_id is null then
    raise exception 'create_service_invoice: caller is not a technician';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'create_service_invoice: org mismatch';
  end if;

  select * into v_visit from public.service_visits where id = p_visit_id and org_id = p_org_id;
  if v_visit is null then
    raise exception 'create_service_invoice: visit % not found', p_visit_id;
  end if;
  if v_visit.technician_id is distinct from v_tech_id then
    raise exception 'create_service_invoice: visit % does not belong to the calling technician', p_visit_id;
  end if;

  select * into v_ticket from public.service_tickets where id = v_visit.ticket_id and org_id = p_org_id;
  if v_ticket is null then
    raise exception 'create_service_invoice: ticket for visit % not found', p_visit_id;
  end if;

  select * into v_settings from public.settings where org_id = p_org_id;
  if v_settings is null then
    raise exception 'create_service_invoice: no settings row for org %', p_org_id;
  end if;

  -- A completed ticket is never invoiced (or credited) twice. The same technician repeating the call (offline-queue replay)
  -- gets the existing invoice back and nothing else is written; anyone else gets an error.
  if v_ticket.status = 'completed' then
    if v_ticket.invoice_id is not null and v_visit.technician_id = v_tech_id then
      -- 20270225100000: a replay that does not match the bill on record (e.g. a bill made by hand while the phone's real
      -- bill was being refused) must not vanish: the phone deletes the job on this success, so staff get the
      -- technician's figures. Same charge + same spare lines = a plain replay, exactly as before.
      v_replay_spares := case when jsonb_typeof(p_spares) = 'array' then p_spares else '[]'::jsonb end;
      v_replay_custom := case when jsonb_typeof(p_custom_spares) = 'array' then p_custom_spares else '[]'::jsonb end;
      v_replay_charge := case when p_is_chargeable or v_ticket.type::text = 'rework' then coalesce(p_service_charge, 0) else 0 end;
      select count(*), coalesce(round(sum(c.price * c.qty), 2), 0) into v_rc_count, v_rc_total
      from jsonb_to_recordset(v_replay_custom) as c(name text, qty integer, price numeric);
      select count(*), coalesce(round(sum(u.cost), 2), 0) into v_oc_count, v_oc_total
      from public.service_spares_used u join public.spares s on s.id = u.spare_id
      where u.visit_id = p_visit_id and s.added_by_technician is not null;
      v_replay_conflict := v_replay_charge <> coalesce(v_visit.service_charge, 0)
        or v_rc_count <> v_oc_count or v_rc_total <> v_oc_total
        or exists (
          select 1
          from (select r.spare_id, sum(r.qty) as q from jsonb_to_recordset(v_replay_spares) as r(spare_id uuid, qty integer) group by r.spare_id) a
          full join (select u.spare_id, sum(u.qty) as q from public.service_spares_used u join public.spares s on s.id = u.spare_id
                     where u.visit_id = p_visit_id and s.added_by_technician is null group by u.spare_id) b on b.spare_id = a.spare_id
          where a.q is distinct from b.q);

      if v_replay_conflict then
        select format('%s''s bill for %s (ticket %s) reached the server after the job was already closed with a different bill (bill %s, Rs %s). The technician''s bill was NOT added. Technician''s bill: service Rs %s%s%s%s; payment %s%s. Check with the technician and correct the bill.',
            coalesce(p.full_name, 'A technician'), coalesce(cu.name, 'a customer'),
            coalesce('#' || v_ticket.ticket_no::text, upper(left(v_ticket.id::text, 8))),
            upper(left(v_ticket.invoice_id::text, 8)), to_char(coalesce(i.total, 0), 'FM999999990.00'),
            to_char(v_replay_charge, 'FM999999990.00'),
            coalesce('; spares: ' || (select string_agg(format('%s x %s', coalesce(sp.name, 'unknown spare'), r.qty), ', ')
              from jsonb_to_recordset(v_replay_spares) as r(spare_id uuid, qty integer)
              left join public.spares sp on sp.id = r.spare_id and sp.org_id = p_org_id), ''),
            coalesce('; spares not in inventory: ' || (select string_agg(format('%s x %s at Rs %s', left(btrim(c.name), 80), c.qty, to_char(c.price, 'FM999999990.00')), ', ')
              from jsonb_to_recordset(v_replay_custom) as c(name text, qty integer, price numeric)), ''),
            case when coalesce(p_discount_percent, 0) > 0 then format('; discount %s%%', p_discount_percent) else '' end,
            p_payment_method::text,
            case when p_amount_paid is not null then format(', paid Rs %s', to_char(p_amount_paid, 'FM999999990.00')) else '' end)
        into v_replay_body
        from public.technicians t
        join public.profiles p on p.id = t.profile_id
        left join public.customers cu on cu.id = v_ticket.customer_id
        left join public.invoices i on i.id = v_ticket.invoice_id
        where t.id = v_tech_id;

        -- operation_admin and master both see it (the master's page lists only role = master rows). A repeated replay
        -- with the same figures adds nothing.
        insert into public.notifications (org_id, role, type, title, body, ref_id)
        select p_org_id, r.role, 'service_bill_replay_conflict', 'Technician bill not added: job already billed', v_replay_body, v_ticket.id
        from unnest(array['operation_admin', 'master']::public.user_role[]) as r(role)
        where not exists (select 1 from public.notifications n where n.org_id = p_org_id and n.type = 'service_bill_replay_conflict'
                            and n.ref_id = v_ticket.id and n.role = r.role and n.body = v_replay_body);
      end if;

      return jsonb_build_object('invoice_id', v_ticket.invoice_id,
        'total', (select i.total from public.invoices i where i.id = v_ticket.invoice_id),
        'approval_id', null, 'already_completed', true, 'conflict', v_replay_conflict);
    end if;
    raise exception 'create_service_invoice: ticket % is already completed', v_ticket.id;
  end if;

  if p_discount_percent < 0 then
    raise exception 'create_service_invoice: discount cannot be negative';
  end if;
  if p_discount_percent > v_settings.discount_admin_max then
    raise exception 'create_service_invoice: discount % exceeds the admin limit of %', p_discount_percent, v_settings.discount_admin_max;
  end if;

  if p_payment_method = 'transfer'
     and (nullif(p_txn_id, '') is null or nullif(p_payment_description, '') is null) then
    raise exception 'create_service_invoice: bank transfer requires a transaction ID and description';
  end if;

  -- REWORK (20270102100100): the server, never the app, decides whether a rework visit is chargeable.
  -- Any service charge or any spare => rework-paid (owner Q1/Q2, no approval); nothing => free rework at 0.
  if v_ticket.type::text = 'rework' then
    p_is_chargeable := coalesce(p_service_charge, 0) > 0
      or (p_spares is not null and jsonb_typeof(p_spares) = 'array' and jsonb_array_length(p_spares) > 0)
      or (p_custom_spares is not null and jsonb_typeof(p_custom_spares) = 'array' and jsonb_array_length(p_custom_spares) > 0);
    update public.service_tickets
      set rework_outcome = case when p_is_chargeable then 'paid' else 'free' end
      where id = v_ticket.id;
  end if;

  if v_ticket.type = 'amc' and v_ticket.contract_id is not null then
    select plan_id into v_amc_plan_id from public.amc_contracts where id = v_ticket.contract_id;
  end if;

  v_effective_charge := case when p_is_chargeable then coalesce(p_service_charge, 0) else 0 end;
  v_subtotal := v_effective_charge;

  if p_spares is not null and jsonb_array_length(p_spares) > 0 then
    for v_item in select * from jsonb_to_recordset(p_spares) as x(spare_id uuid, qty integer)
    loop
      if v_item.qty is null or v_item.qty <= 0 then
        raise exception 'create_service_invoice: qty must be positive for spare %', v_item.spare_id;
      end if;
      select price into v_price from public.spares where id = v_item.spare_id and org_id = p_org_id;
      if v_price is null then
        raise exception 'create_service_invoice: spare % not found in org %', v_item.spare_id, p_org_id;
      end if;
      v_is_spare_covered := v_amc_plan_id is null or exists (
        select 1 from public.amc_plan_covered_spares cs
        where cs.plan_id = v_amc_plan_id and cs.spare_id = v_item.spare_id
      );
      if p_is_chargeable or not v_is_spare_covered then
        v_subtotal := v_subtotal + (v_price * v_item.qty);
      end if;
    end loop;
  end if;

  -- Technician-added spares: validated before anything is written. Never AMC-covered (not in the master), so always
  -- billed at the price the technician typed, free visit or not; 0 is allowed for a goodwill part.
  p_custom_spares := coalesce(p_custom_spares, '[]'::jsonb);
  if jsonb_typeof(p_custom_spares) <> 'array' then
    raise exception 'create_service_invoice: custom spares must be a list';
  end if;
  for v_custom in select * from jsonb_to_recordset(p_custom_spares) as x(name text, qty integer, price numeric)
  loop
    if length(btrim(coalesce(v_custom.name, ''))) not between 1 and 80 then
      raise exception 'create_service_invoice: a spare not in inventory needs a name of 1 to 80 characters';
    end if;
    if v_custom.qty is null or v_custom.qty not between 1 and 999 then
      raise exception 'create_service_invoice: qty must be 1 to 999 for spare %', btrim(v_custom.name);
    end if;
    if v_custom.price is null or v_custom.price < 0 or v_custom.price > 100000 or v_custom.price <> round(v_custom.price, 2) then
      raise exception 'create_service_invoice: price for spare % must be 0 to 100000', btrim(v_custom.name);
    end if;
    v_subtotal := v_subtotal + (v_custom.price * v_custom.qty);
  end loop;

  v_discount := round(v_subtotal * p_discount_percent / 100, 2);
  v_gst_inclusive := coalesce(p_gst_inclusive, v_settings.prices_include_gst, false);
  v_gst := public._gst_amount(v_subtotal - v_discount, case when coalesce(p_no_gst, false) then 0 else v_settings.gst_rate end, v_gst_inclusive);
  v_total := v_subtotal - v_discount + case when v_gst_inclusive then 0 else v_gst end;

  v_amount_paid := coalesce(p_amount_paid, v_total);
  if v_amount_paid < 0 then
    raise exception 'create_service_invoice: amount_paid cannot be negative';
  end if;
  if v_amount_paid > v_total then
    raise exception 'create_service_invoice: amount_paid (%) cannot exceed the invoice total (%)', v_amount_paid, v_total;
  end if;

  insert into public.invoices (
    org_id, customer_id, type, subtotal, discount, gst, total, gst_inclusive,
    payment_method, txn_id, payment_description, payment_status, amount_paid
  ) values (
    p_org_id, v_ticket.customer_id, 'spare', v_subtotal, v_discount, v_gst, v_total, v_gst_inclusive,
    p_payment_method, nullif(p_txn_id, ''), nullif(p_payment_description, ''),
    public._derive_payment_status(v_amount_paid, v_total), v_amount_paid
  ) returning * into v_invoice;

  -- F8 (2026-12-04, owner's 2026-12-01 choice): a bill left part-paid on site needs a follow-up date; the technician who
  -- billed it and the master (accounts owner, else oldest active master — same rule as create_sale) get a task due that
  -- day. Paid in full later -> the existing invoices trigger closes the tasks. UPI starts at 0 until the office confirms
  -- the QR payment, so it never asks for a date. More than Rs 1 owed only (paise rounding never demands a follow-up).
  v_fu_balance := v_invoice.total - v_invoice.amount_paid;
  if p_payment_method is distinct from 'upi' and v_fu_balance > 1 then
    if p_payment_followup_date is null then
      raise exception 'create_service_invoice: a payment follow-up date is required when the bill is not fully paid';
    end if;
    if p_payment_followup_date < (now() at time zone 'Asia/Kolkata')::date then
      raise exception 'create_service_invoice: payment follow-up date % is in the past', p_payment_followup_date;
    end if;
    select c.name into v_fu_customer from public.customers c where c.id = v_invoice.customer_id;
    select coalesce(s.default_accounts_owner_id,
             (select p.id from public.profiles p where p.org_id = p_org_id and p.role = 'master' and p.is_active order by p.created_at limit 1))
      into v_fu_master from public.settings s where s.org_id = p_org_id;
    v_fu_title := format('Collect %s from %s — bill %s',
      to_char(v_fu_balance, 'FM999999999990.00'), coalesce(v_fu_customer, 'customer'), upper(left(v_invoice.id::text, 8)));
    insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
    values (p_org_id, auth.uid(), auth.uid(), v_fu_title, p_payment_followup_date, 'system', 'invoice_payment_followup', v_invoice.id);
    if v_fu_master is not null and v_fu_master is distinct from auth.uid() then
      insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
      values (p_org_id, v_fu_master, auth.uid(), v_fu_title, p_payment_followup_date, 'system', 'invoice_payment_followup', v_invoice.id);
    end if;
  end if;

  if p_spares is not null and jsonb_array_length(p_spares) > 0 then
    for v_item in select * from jsonb_to_recordset(p_spares) as x(spare_id uuid, qty integer)
    loop
      select price, cost_price into v_price, v_cost from public.spares where id = v_item.spare_id and org_id = p_org_id;
      v_is_spare_covered := v_amc_plan_id is null or exists (
        select 1 from public.amc_plan_covered_spares cs
        where cs.plan_id = v_amc_plan_id and cs.spare_id = v_item.spare_id
      );
      v_price := case when p_is_chargeable or not v_is_spare_covered then v_price else 0 end;
      v_line_discount := round(v_price * v_item.qty * p_discount_percent / 100, 2);

      insert into public.invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost)
      values (p_org_id, v_invoice.id, 'spare', v_item.spare_id, v_item.qty, v_price, v_line_discount, v_cost);

      insert into public.service_spares_used (org_id, visit_id, spare_id, qty, cost)
      values (p_org_id, p_visit_id, v_item.spare_id, v_item.qty, v_price * v_item.qty);

      -- This technician's own van balance first (was the pooled, org-wide
      -- `inventory` location='van' row - see this migration's header).
      update public.technician_stock_levels
        set stock_qty = stock_qty - v_item.qty, updated_at = now()
        where org_id = p_org_id and technician_id = v_tech_id
          and item_type = 'spare' and item_id = v_item.spare_id and stock_qty >= v_item.qty
        returning stock_qty into v_new_stock;

      if v_new_stock is not null then
        v_movement_reason := 'service_use_van';
      else
        -- Van didn't cover it (never handed over, or not enough) - fall
        -- back to warehouse, same conditional UPDATE as before, but now
        -- tagged so Group 5 reporting can flag the shortfall distinctly
        -- from a normal van deduction.
        update public.inventory
          set stock_qty = stock_qty - v_item.qty
          where org_id = p_org_id and item_type = 'spare' and item_id = v_item.spare_id
            and location = 'warehouse' and stock_qty >= v_item.qty
          returning stock_qty into v_new_stock;
        v_movement_reason := 'service_use_shortfall';
      end if;
      -- 20270220100000: neither the van nor the warehouse covers it. The part was fitted, so the bill still goes
      -- through (refusing it left the visit closed by OTP with no bill, and the job kept coming back). Nothing is
      -- taken from stock (stock_qty >= 0 is a check) and no movement row is written; staff are told to correct stock.
      if v_new_stock is null then
        v_movement_reason := 'service_use_no_stock';
        insert into public.notifications (org_id, role, type, title, body, ref_id)
        select p_org_id, 'operation_admin', 'spare_billed_no_stock', 'Spare billed with no stock recorded',
          format('%s billed %s x %s with no van or warehouse stock recorded; nothing was taken from stock. Correct this spare''s stock.',
            coalesce(p.full_name, 'A technician'), v_item.qty, coalesce(s.name, 'a spare')),
          p_visit_id
        from public.technicians t
        join public.profiles p on p.id = t.profile_id
        left join public.spares s on s.id = v_item.spare_id
        where t.id = v_tech_id;
      else
        insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
        values (p_org_id, 'spare', v_item.spare_id, -v_item.qty, v_movement_reason, p_visit_id, v_tech_id);
      end if;

      -- NEW (requirement 6): a shortfall must be flagged for staff, not just tagged in the
      -- ledger. role='operation_admin' reaches master too via notifications_select_own_role's
      -- is_master() widening -- sales_admin, correctly, does not see it.
      if v_movement_reason = 'service_use_shortfall' then
        insert into public.notifications (org_id, role, type, title, body, ref_id)
        select p_org_id, 'operation_admin', 'spare_use_shortfall', 'Spare used with no recorded van stock',
          format('%s used %s x %s on a job without enough recorded van stock; drawn from the warehouse instead. Consider a hand-over.',
            coalesce(p.full_name, 'A technician'), v_item.qty, coalesce(s.name, 'a spare')),
          p_visit_id
        from public.technicians t
        join public.profiles p on p.id = t.profile_id
        left join public.spares s on s.id = v_item.spare_id
        where t.id = v_tech_id;
      end if;
    end loop;
  end if;

  -- Technician-added spares: one hidden spares row per line (inactive, so no picker ever offers it), then the same
  -- invoice line + spares-used rows a catalog spare gets. No stock to take: the part was never in inventory.
  for v_custom in select * from jsonb_to_recordset(p_custom_spares) as x(name text, qty integer, price numeric)
  loop
    insert into public.spares (org_id, name, price, is_active, added_by_technician)
    values (p_org_id, btrim(v_custom.name), v_custom.price, false, v_tech_id)
    returning id into v_custom_spare_id;

    insert into public.invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost)
    values (p_org_id, v_invoice.id, 'spare', v_custom_spare_id, v_custom.qty, v_custom.price,
            round(v_custom.price * v_custom.qty * p_discount_percent / 100, 2), null);

    insert into public.service_spares_used (org_id, visit_id, spare_id, qty, cost)
    values (p_org_id, p_visit_id, v_custom_spare_id, v_custom.qty, v_custom.price * v_custom.qty);

    v_custom_count := v_custom_count + 1;
    v_custom_total := v_custom_total + v_custom.price * v_custom.qty;
  end loop;

  -- Master sees every bill with spares not in inventory (operation_admin reaches master via is_master() widening).
  if v_custom_count > 0 then
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    select p_org_id, 'operation_admin', 'custom_spare_billed', 'Spare not in inventory billed',
      format('%s billed %s spare(s) not in inventory for Rs %s to %s (ticket %s, bill %s).',
        coalesce(p.full_name, 'A technician'), v_custom_count, to_char(v_custom_total, 'FM999999990.00'),
        coalesce(c.name, 'a customer'), upper(left(v_ticket.id::text, 8)), upper(left(v_invoice.id::text, 8))),
      v_ticket.id
    from public.technicians t
    join public.profiles p on p.id = t.profile_id
    left join public.customers c on c.id = v_ticket.customer_id
    where t.id = v_tech_id;
  end if;

  -- INSTALLATION TRACKING: distinct from spares - logs which products were
  -- newly installed on this visit, purely for incentive counting (no
  -- invoice line, no stock movement - the product itself was already sold/
  -- stocked through its own path; this just credits the technician).
  if p_installations is not null and jsonb_array_length(p_installations) > 0 then
    for v_install in select * from jsonb_to_recordset(p_installations) as x(product_id uuid, qty integer)
    loop
      if v_install.qty is null or v_install.qty <= 0 then
        raise exception 'create_service_invoice: qty must be positive for installed product %', v_install.product_id;
      end if;
      if not exists (select 1 from public.products where id = v_install.product_id and org_id = p_org_id) then
        raise exception 'create_service_invoice: product % not found in org %', v_install.product_id, p_org_id;
      end if;

      insert into public.installations_logged (org_id, visit_id, technician_id, product_id, qty)
      values (p_org_id, p_visit_id, v_tech_id, v_install.product_id, v_install.qty);
    end loop;
  end if;

  -- Installation incentive: the ticket's per-unit charge (a master-editable snapshot) x units logged for the ticket's
  -- product, minimum 1. Created PENDING; the master approves it before Compute counts it. One credit per ticket+technician.
  if v_ticket.type = 'installation' and v_ticket.product_id is not null and coalesce(v_ticket.installation_charge_snapshot, 0) > 0 then
    select greatest(1, coalesce(sum(il.qty), 0))::integer into v_credit_qty
    from public.installations_logged il
    where il.visit_id = p_visit_id and il.product_id = v_ticket.product_id;
    insert into public.installation_incentive_credits (org_id, ticket_id, visit_id, technician_id, product_id, qty, unit_amount, amount, status)
    values (p_org_id, v_ticket.id, p_visit_id, v_tech_id, v_ticket.product_id, v_credit_qty,
            v_ticket.installation_charge_snapshot, v_ticket.installation_charge_snapshot * v_credit_qty, 'pending')
    on conflict (ticket_id, technician_id) do nothing;
    if found then
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (p_org_id, 'master', 'installation_credit_pending', 'Installation incentive to approve',
              format('Installation completed: incentive of %s (%s unit(s)) is waiting for your approval.',
                     v_ticket.installation_charge_snapshot * v_credit_qty, v_credit_qty), v_ticket.id);
    end if;
  end if;

  update public.service_visits
    set service_charge = v_effective_charge, discount = p_discount_percent
    where id = p_visit_id;

  update public.service_tickets set status = 'completed', invoice_id = v_invoice.id where id = v_ticket.id;
  update public.appointments set status = 'completed'
    where ticket_id = v_ticket.id and technician_id = v_tech_id and status in ('scheduled', 'in_progress');

  if v_ticket.type = 'amc' and v_ticket.contract_id is not null then
    update public.amc_contracts
      set next_service_date = (
        select min((a.scheduled_at at time zone 'Asia/Kolkata')::date)
        from public.service_tickets st
        join public.appointments a on a.ticket_id = st.id
        where st.contract_id = v_ticket.contract_id
          and st.type = 'amc'
          and a.status in ('scheduled', 'in_progress')
      )
      where id = v_ticket.contract_id;
  end if;

  if v_ticket.type = 'warranty' and v_ticket.warranty_id is not null then
    update public.warranties
      set next_service_date = (
        select min((a.scheduled_at at time zone 'Asia/Kolkata')::date)
        from public.service_tickets st
        join public.appointments a on a.ticket_id = st.id
        where st.warranty_id = v_ticket.warranty_id
          and st.type = 'warranty'
          and a.status in ('scheduled', 'in_progress')
      )
      where id = v_ticket.warranty_id;
  end if;

  if v_ticket.type = 'rental' and v_ticket.rental_contract_id is not null then
    select * into v_rental_contract from public.rental_contracts where id = v_ticket.rental_contract_id;
    if v_rental_contract.status = 'active' then
      select * into v_rental_plan from public.rental_plans where id = v_rental_contract.plan_id;
      -- next visit: round(12 / visits_per_year) months from today (was integer division), rolled to a working day
      v_rental_interval_months := greatest(1, public._visit_month_offset(v_rental_plan.visits_per_year, 1));
      v_rental_visit_date := public._visit_working_day(p_org_id, ((now() at time zone 'Asia/Kolkata')::date + make_interval(months => v_rental_interval_months))::date);
      v_rental_address_id := coalesce(v_rental_contract.address_id, v_ticket.address_id);

      insert into public.service_tickets (
        org_id, customer_id, address_id, product_id, name_of_complaint, nature_of_complaint,
        type, priority, status, channel, rental_contract_id
      ) values (
        p_org_id, v_rental_contract.customer_id, v_rental_address_id, v_rental_contract.product_id,
        'Rental scheduled service', v_rental_plan.name, 'rental', 'normal', 'open', 'walk_in', v_rental_contract.id
      )
      returning id into v_rental_ticket_id;

      insert into public.appointments (org_id, ticket_id, mode, scheduled_at, available_from, available_to, status)
      values (p_org_id, v_rental_ticket_id, 'datetime', public._visit_start_ts(p_org_id, v_rental_visit_date),
              public._visit_window_from(p_org_id), public._visit_window_to(p_org_id), 'scheduled');

      perform public._auto_assign_ticket_internal(v_rental_ticket_id, p_org_id, p_skip_rating_logic => true);

      update public.rental_contracts set next_service_date = v_rental_visit_date where id = v_rental_contract.id;
    end if;
  end if;

  if p_discount_percent > v_settings.discount_tech_max then
    insert into public.approvals (org_id, type, ref_id, requested_by, status)
    values (p_org_id, 'discount', v_invoice.id, auth.uid(), 'pending')
    returning id into v_approval_id;
  end if;

  if (now() at time zone 'Asia/Kolkata')::time >= v_settings.work_end then
    update public.attendance
    set shift_end_prompt_pending = true
    where technician_id = v_tech_id and org_id = p_org_id
      and date = (now() at time zone 'Asia/Kolkata')::date;

    insert into public.notifications (org_id, user_id, type, title, body, ref_id)
    select p_org_id, p.id, 'shift_end_prompt', 'Shift end reached',
      format('Your shift ended at %s. Reply to continue or check out.', to_char(v_settings.work_end, 'HH12:MI AM')), v_invoice.id
    from public.technicians t join public.profiles p on p.id = t.profile_id
    where t.id = v_tech_id;
  else
    perform public._auto_assign_next_ticket_to_technician(p_org_id, v_tech_id);
  end if;

  return jsonb_build_object('invoice_id', v_invoice.id, 'total', v_total, 'approval_id', v_approval_id);
end;
$function$;

revoke all on function public.create_service_invoice(uuid, uuid, numeric, numeric, jsonb, public.payment_method, text, text, boolean, numeric, jsonb, boolean, boolean, date, jsonb) from public, anon;
grant execute on function public.create_service_invoice(uuid, uuid, numeric, numeric, jsonb, public.payment_method, text, text, boolean, numeric, jsonb, boolean, boolean, date, jsonb) to authenticated;

drop function public.installation_units_left(uuid);
drop function public._installation_units_left(uuid);
drop trigger service_tickets_source_invoice on public.service_tickets;
drop function public._service_ticket_source_invoice();
alter table public.service_tickets drop column source_invoice_id;
alter table public.settings drop column technicians_own_stock_only;
