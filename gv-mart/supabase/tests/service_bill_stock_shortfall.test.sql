-- DB tests for 20270220100000_service_bill_stock_shortfall (build-docs/features/service-bill-stock-shortfall.md; AC numbers match it).
-- Run after the shared helpers and the migration body, in ONE request; ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_p uuid; v_t uuid; v_c uuid; v_addr uuid; v_tk uuid; v_v uuid;
  v_sp_zero uuid; v_sp_wh uuid; v_sp_van uuid;
  v_res jsonb; v_err text; v_inv uuid; v_n int;
  SIG constant text := 'uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date,jsonb';
begin
  insert into organizations (name) values ('__TEST_bill_stock_shortfall') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_p := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p, true, 480) returning id into v_t;
  insert into customers (org_id, name) values (v_org, '__TEST_ bss cust') returning id into v_c;
  insert into addresses (org_id, customer_id) values (v_org, v_c) returning id into v_addr;
  -- zero: no stock anywhere (like 163 of 171 live spares); wh: warehouse 5; van: this technician's van 2
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ bss zero', 100, 60) returning id into v_sp_zero;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ bss wh', 200, 120) returning id into v_sp_wh;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ bss van', 300, 180) returning id into v_sp_van;
  insert into inventory (org_id, item_type, item_id, location, stock_qty) values (v_org, 'spare', v_sp_wh, 'warehouse', 5);
  insert into technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty) values (v_org, v_t, 'spare', v_sp_van, 2);

  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ bss job') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() - interval '1 hour', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '40 minutes') returning id into v_v;

  -- AC3: no bill yet -> OTP refuses with bill_missing and the visit stays open
  perform pg_temp.as_user(v_p);
  begin
    perform public.verify_visit_otp(v_org, v_v, '', false, null);
    v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 OTP without a bill raises bill_missing', v_err like 'verify_visit_otp: bill_missing%', v_err);
  perform pg_temp.chk('AC3 visit still open after the refusal', (select timer_end is null from service_visits where id = v_v));

  -- AC1 + AC2: one bill with zero x1, wh x1, van x1; service 350, no GST -> 350 + 100 + 200 + 300 = 950
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 350, 0,
    jsonb_build_array(jsonb_build_object('spare_id', v_sp_zero, 'qty', 1), jsonb_build_object('spare_id', v_sp_wh, 'qty', 1), jsonb_build_object('spare_id', v_sp_van, 'qty', 1)),
    'cash', null, null, true, null, '[]'::jsonb, null, true, null, '[]'::jsonb);
  perform pg_temp.as_pg();
  v_inv := (v_res ->> 'invoice_id')::uuid;
  perform pg_temp.chk('AC1 bill with a zero-stock spare succeeds, total 950', (select total = 950 from invoices where id = v_inv), v_res::text);
  perform pg_temp.chk('AC1 ticket completed and linked to the bill', (select status = 'completed' and invoice_id = v_inv from service_tickets where id = v_tk));
  perform pg_temp.chk('AC1 three invoice lines incl. the zero-stock spare at its price',
    (select count(*) from invoice_items where invoice_id = v_inv and item_type = 'spare') = 3
    and exists (select 1 from invoice_items where invoice_id = v_inv and item_id = v_sp_zero and qty = 1 and price = 100 and cost = 60));
  perform pg_temp.chk('AC1 spares-used rows for all three', (select count(*) from service_spares_used where visit_id = v_v) = 3);
  perform pg_temp.chk('AC1 zero-stock spare: no stock row made, no movement row',
    not exists (select 1 from inventory where item_id = v_sp_zero) and not exists (select 1 from inventory_movements where item_id = v_sp_zero));
  -- 20270311100000: one 'spare_not_own_stock' alert per bill for operation_admin AND master, ref = ticket (was a
  -- per-line operation_admin-only 'spare_billed_no_stock' with ref = visit).
  select count(*) into v_n from notifications where org_id = v_org and type = 'spare_not_own_stock';
  perform pg_temp.chk('AC1 one no-stock notification per role (operation_admin + master) naming the spare',
    v_n = 2
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock' and ref_id = v_tk
           and role in ('operation_admin', 'master') and body like '%1 x __TEST_ bss zero (no stock recorded, nothing taken - correct its stock)%') = 2,
    (select string_agg(body, ' | ') from notifications where org_id = v_org and type = 'spare_not_own_stock'));
  perform pg_temp.chk('AC2 van spare still taken from the van first (2 -> 1), reason service_use_van',
    (select stock_qty from technician_stock_levels where technician_id = v_t and item_id = v_sp_van) = 1
    and exists (select 1 from inventory_movements where item_id = v_sp_van and change_qty = -1 and reason = 'service_use_van'));
  perform pg_temp.chk('AC2 warehouse spare still taken from the warehouse (5 -> 4), reason service_use_shortfall + its notification',
    (select stock_qty from inventory where item_id = v_sp_wh and location = 'warehouse') = 4
    and exists (select 1 from inventory_movements where item_id = v_sp_wh and change_qty = -1 and reason = 'service_use_shortfall')
    and exists (select 1 from notifications where org_id = v_org and type = 'spare_not_own_stock' and ref_id = v_tk
                  and body like '%1 x __TEST_ bss wh (taken from the warehouse)%' and body not like '%__TEST_ bss van%'));

  -- AC3 (positive): with the bill landed, OTP (no code) closes the visit
  perform pg_temp.as_user(v_p);
  v_res := public.verify_visit_otp(v_org, v_v, '', false, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 OTP closes the visit once the bill exists', (v_res ->> 'ok')::boolean and (select timer_end is not null from service_visits where id = v_v), v_res::text);

  -- replay of the same queued bill: existing invoice back, nothing new written
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 350, 0, jsonb_build_array(jsonb_build_object('spare_id', v_sp_zero, 'qty', 1)),
    'cash', null, null, true, null, '[]'::jsonb, null, true, null, '[]'::jsonb);
  perform pg_temp.as_pg();
  perform pg_temp.chk('replay returns the same invoice, already_completed, no extra lines',
    (v_res ->> 'invoice_id')::uuid = v_inv and (v_res ->> 'already_completed')::boolean
    and (select count(*) from invoice_items where invoice_id = v_inv) = 3, v_res::text);

  -- partial van balance (van 1, need 2) and no warehouse row: billed, nothing taken, van stays 1
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ bss job 2') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() + interval '2 hours', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '10 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 0, 0, jsonb_build_array(jsonb_build_object('spare_id', v_sp_van, 'qty', 2)),
    'cash', null, null, true, null, '[]'::jsonb, null, true, null, '[]'::jsonb);
  perform pg_temp.as_pg();
  perform pg_temp.chk('partial van: billed 2 x 300, van stays 1, no movement for this visit',
    (select total = 600 from invoices where id = (v_res ->> 'invoice_id')::uuid)
    and (select stock_qty from technician_stock_levels where technician_id = v_t and item_id = v_sp_van) = 1
    and not exists (select 1 from inventory_movements where ref_id = v_v), v_res::text);

  -- input checks still refuse before any stock logic. Needs a fresh open job: the last one is completed, and a completed
  -- ticket returns already_completed before any check (1st rehearsal run's FAIL was this test reusing it).
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ bss job 3') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() + interval '4 hours', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '5 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p);
  begin
    perform public.create_service_invoice(v_org, v_v, 0, 0, jsonb_build_array(jsonb_build_object('spare_id', gen_random_uuid(), 'qty', 1)),
      'cash', null, null, true, null, '[]'::jsonb, null, true, null, '[]'::jsonb);
    v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('unknown spare still refused', v_err like 'create_service_invoice:%', v_err);

  -- AC5: one create_service_invoice, Copilot's renamed copy gone, grants as before
  perform pg_temp.chk('AC5 exactly one create_service_invoice and no create_service_invoice_v20261114',
    (select count(*) from pg_proc where proname = 'create_service_invoice') = 1
    and not exists (select 1 from pg_proc where proname = 'create_service_invoice_v20261114'));
  perform pg_temp.chk('AC5 create_service_invoice grants: authenticated + service_role yes, anon no',
    has_function_privilege('authenticated', format('public.create_service_invoice(%s)', SIG), 'execute')
    and has_function_privilege('service_role', format('public.create_service_invoice(%s)', SIG), 'execute')
    and not has_function_privilege('anon', format('public.create_service_invoice(%s)', SIG), 'execute'));
  perform pg_temp.chk('AC5 verify_visit_otp grants unchanged (authenticated yes, anon no)',
    has_function_privilege('authenticated', 'public.verify_visit_otp(uuid,uuid,text,boolean,text)', 'execute')
    and not has_function_privilege('anon', 'public.verify_visit_otp(uuid,uuid,text,boolean,text)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
