-- DB tests for 20270315100000_delivery_handover (build-docs/features/delivery-handover.md, step F).
-- Run after 20270310100000 .. 20270315100000 in ONE request. Self-contained (own pg_temp helpers); ends in RAISE so
-- everything rolls back. pg_temp.chk is only ever called as the session owner (after as_pg).
-- Names: AC1..AC5 = feature acceptance criteria, D5 = delivery pay, SEC = role / org / grant checks, SN = serial rules,
-- LED = ledgers, DUE = deliveries due list, OLD = tech_mark_delivery_picked_up for old app versions, REL = break / check-out release.
do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_sales uuid; v_ops2 uuid; v_tp1 uuid; v_tp2 uuid; v_t1 uuid; v_t2 uuid;
  v_cust uuid; v_brand uuid; v_model uuid; v_p1 uuid; v_p2 uuid;
  v_inv1 uuid; v_inv2 uuid; v_inv3 uuid; v_inv4 uuid; v_inv5 uuid; v_inv6 uuid; v_inv7 uuid; v_inv8 uuid;
  v_w1 uuid; v_w2 uuid; v_w3 uuid;
  v_tk1 uuid; v_tk2 uuid; v_tk3 uuid; v_tk4 uuid; v_tk5 uuid; v_tk6 uuid; v_tk7 uuid; v_tk8 uuid;
  v_v uuid; v_h1 uuid; v_h3 uuid; v_r text; v_j jsonb; v_at timestamptz; v_n integer; v_n2 integer; v_cred record;
  v_pass integer; v_fail integer;
  c_sign constant text := 'data:image/png;base64,AAAA';
begin
  create temp table if not exists res (n serial, line text);
  create or replace function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
  begin insert into pg_temp.res(line) values (case when coalesce(p_ok, false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
  create or replace function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
  declare v uuid := gen_random_uuid();
  begin
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
    insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role || ' ' || left(v::text, 4), p_role::public.user_role, true)
      on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id, full_name = excluded.full_name;
    return v;
  end $f$;
  create or replace function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
  begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
  create or replace function pg_temp.as_pg() returns void language plpgsql as $f$
  begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
  -- Runs one SQL expression as a user; returns its value as text, or 'ERR: <message>'.
  create or replace function pg_temp.try(p_uid uuid, p_sql text) returns text language plpgsql as $f$
  declare v text;
  begin
    perform pg_temp.as_user(p_uid);
    execute 'select (' || p_sql || ')::text' into v;
    perform pg_temp.as_pg();
    return coalesce(v, '<null>');
  exception when others then
    perform pg_temp.as_pg();
    return 'ERR: ' || sqlerrm;
  end $f$;
  -- A sale (product invoice) with its lines.
  create or replace function pg_temp.sale(p_org uuid, p_cust uuid, p_lines jsonb) returns uuid language plpgsql as $f$
  declare v uuid;
  begin
    insert into public.invoices (org_id, customer_id, type, subtotal, gst, total, amount_paid, payment_status)
      values (p_org, p_cust, 'product', 10000, 0, 10000, 10000, 'paid') returning id into v;
    insert into public.invoice_items (org_id, invoice_id, item_type, item_id, qty, price)
      select p_org, v, 'product', x.item_id, x.qty, 5000 from jsonb_to_recordset(p_lines) as x(item_id uuid, qty integer);
    return v;
  end $f$;
  -- A delivery ticket from that sale, assigned (scheduled today) to p_tech.
  create or replace function pg_temp.dtk(p_org uuid, p_cust uuid, p_tech uuid, p_inv uuid, p_product uuid, p_type text default 'delivery') returns uuid language plpgsql as $f$
  declare v uuid;
  begin
    insert into public.service_tickets (org_id, customer_id, product_id, type, status, name_of_complaint, invoice_id, includes_delivery)
      values (p_org, p_cust, p_product, p_type::public.ticket_type, 'assigned', '__TEST_ delivery', p_inv, true) returning id into v;
    insert into public.appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (p_org, v, p_tech,
      -- staggered back 2 hours per earlier job in the org: now() is fixed in the transaction and appointments may not overlap per technician
      now() - interval '2 hours' * (select count(*) from public.appointments a where a.org_id = p_org), 'scheduled');
    return v;
  end $f$;
  create or replace function pg_temp.held(p_tech uuid, p_id uuid) returns integer language sql as $f$
    select coalesce((select stock_qty from public.technician_stock_levels where technician_id = p_tech and item_id = p_id), 0) $f$;
  create or replace function pg_temp.wh(p_org uuid, p_id uuid) returns integer language sql as $f$
    select coalesce((select stock_qty from public.inventory where org_id = p_org and item_id = p_id and location = 'warehouse'), 0) $f$;
  -- Result text -> jsonb / timestamptz; null for 'ERR: ...' / '<null>' so a refusal fails its check instead of aborting the run.
  create or replace function pg_temp.j(p text) returns jsonb language sql as $f$
    select case when p like 'ERR:%' or p = '<null>' then null else p::jsonb end $f$;
  create or replace function pg_temp.ts(p text) returns timestamptz language sql as $f$
    select case when p like 'ERR:%' or p = '<null>' then null else p::timestamptz end $f$;
  create or replace function pg_temp.units(p jsonb) returns text language sql as $f$ select quote_literal(p::text) || '::jsonb' $f$;

  -- ── fixtures ──
  insert into organizations (name) values ('__TEST_delivery_handover') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  insert into organizations (name) values ('__TEST_delivery_handover_other') returning id into v_org2;
  insert into settings (org_id) values (v_org2) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_ops2 := pg_temp.mkuser('operation_admin', v_org2);
  v_tp1 := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp1, true) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp2, true) returning id into v_t2;
  insert into customers (org_id, name) values (v_org, '__TEST_ delivery cust') returning id into v_cust;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO unit', 'ro', v_brand, v_model, 10000) returning id into v_p1;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ Stand', 'ro', v_brand, v_model, 500) returning id into v_p2;
  insert into inventory (org_id, item_type, item_id, location, stock_qty) values
    (v_org, 'product', v_p1, 'warehouse', 10), (v_org, 'product', v_p2, 'warehouse', 10)
    on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;

  -- sale 1: 2 RO units with warranty (one serial empty, one set) + 1 stand without warranty
  v_inv1 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p1, 'qty', 2), jsonb_build_object('item_id', v_p2, 'qty', 1)));
  insert into warranties (org_id, customer_id, product_id, start_date, expiry_date, invoice_id) values (v_org, v_cust, v_p1, current_date, current_date + 365, v_inv1) returning id into v_w1;
  insert into warranties (org_id, customer_id, product_id, start_date, expiry_date, invoice_id, serial_no) values (v_org, v_cust, v_p1, current_date, current_date + 365, v_inv1, 'SN-OLD') returning id into v_w2;
  v_inv2 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p1, 'qty', 1)));
  insert into warranties (org_id, customer_id, product_id, start_date, expiry_date, invoice_id, serial_no) values (v_org, v_cust, v_p1, current_date, current_date + 365, v_inv2, 'TAKEN') returning id into v_w3;
  v_tk1 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv1, v_p1);

  -- ── SEC ──
  perform pg_temp.chk('SEC grants: new RPCs executable by authenticated, not anon',
    has_function_privilege('authenticated', 'public.create_delivery_handover(uuid, jsonb, text, text)', 'execute')
    and has_function_privilege('authenticated', 'public.accept_delivery_handover(uuid, text)', 'execute')
    and has_function_privilege('authenticated', 'public.cancel_delivery_handover(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.delivery_handover_choices(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.deliveries_due()', 'execute')
    and not has_function_privilege('anon', 'public.create_delivery_handover(uuid, jsonb, text, text)', 'execute')
    and not has_function_privilege('anon', 'public.accept_delivery_handover(uuid, text)', 'execute')
    and not has_function_privilege('anon', 'public.cancel_delivery_handover(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.delivery_handover_choices(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.deliveries_due()', 'execute')
    and not has_function_privilege('anon', 'public.verify_visit_otp(uuid, uuid, text, boolean, text)', 'execute')
    and not has_function_privilege('anon', 'public.admin_override_visit_completion(uuid, uuid, text)', 'execute')
    and not has_function_privilege('anon', 'public.tech_mark_delivery_picked_up(uuid)', 'execute'));
  perform pg_temp.chk('SEC internals not executable by authenticated',
    not has_function_privilege('authenticated', 'public._delivery_handover_void(uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public._delivery_handover_recheck(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._release_unstarted_jobs(uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public._trg_delivery_job_pay()', 'execute'));
  perform pg_temp.chk('SEC definer + search_path on every public RPC',
    (select bool_and(p.prosecdef and p.proconfig @> array['search_path=public']) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('create_delivery_handover', 'accept_delivery_handover', 'cancel_delivery_handover',
                                                  'delivery_handover_choices', 'deliveries_due')));
  perform pg_temp.chk('SEC one overload each (no stale signatures)',
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('create_delivery_handover', 'accept_delivery_handover', 'cancel_delivery_handover',
       'tech_mark_delivery_picked_up', 'verify_visit_otp', 'admin_override_visit_completion', 'my_stock_ledger', '_delivery_handover_void', '_release_unstarted_jobs')) = 9);
  perform pg_temp.chk('SEC no direct writes on the hand-over tables',
    not has_table_privilege('authenticated', 'public.delivery_handovers', 'insert')
    and not has_table_privilege('authenticated', 'public.delivery_handovers', 'update')
    and not has_table_privilege('authenticated', 'public.delivery_handover_units', 'insert')
    and has_table_privilege('authenticated', 'public.delivery_handovers', 'select'));

  v_r := pg_temp.try(v_sales, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  perform pg_temp.chk('SEC sales admin cannot hand over', v_r like 'ERR:%only master or operation admin%', v_r);
  v_r := pg_temp.try(v_tp1, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  perform pg_temp.chk('SEC technician cannot hand over', v_r like 'ERR:%only master or operation admin%', v_r);
  v_r := pg_temp.try(v_ops2, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  perform pg_temp.chk('SEC other org: delivery job not found', v_r like 'ERR:%delivery job not found%', v_r);
  v_r := pg_temp.try(v_tp1, format('(select count(*) from public.delivery_handover_choices(%L))', v_tk1));
  perform pg_temp.chk('SEC technician cannot read the office choices', v_r like 'ERR:%only master or operation admin%', v_r);
  v_r := pg_temp.try(v_tp1, '(select count(*) from public.deliveries_due())');
  perform pg_temp.chk('SEC technician cannot read deliveries due', v_r like 'ERR:%only master or operation admin%', v_r);

  -- ── AC1: choices + create ──
  v_r := pg_temp.try(v_ops, format('(select jsonb_agg(to_jsonb(c)) from public.delivery_handover_choices(%L) c)', v_tk1));
  v_j := pg_temp.j(v_r);
  perform pg_temp.chk('AC1 choices: one row per unit of the sale (2 warranties + 1 stand without warranty)',
    jsonb_array_length(v_j) = 3
    and (select count(*) from jsonb_array_elements(v_j) e where e->>'warranty_id' is not null) = 2
    and (select count(*) from jsonb_array_elements(v_j) e where e->>'warranty_id' is null and (e->>'product_id')::uuid = v_p2) = 1
    and not exists (select 1 from jsonb_array_elements(v_j) e where e->>'warranty_id' = v_w3::text), v_r);

  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), '', 'warehouse'));
  perform pg_temp.chk('AC1 office signature required', v_r like 'ERR:%signature is required%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), 'https://x.test/s.png', 'warehouse'));
  perform pg_temp.chk('AC1 signature must be drawn in the app', v_r like 'ERR:%drawn in the app%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units('[]'::jsonb), c_sign, 'warehouse'));
  perform pg_temp.chk('AC1 no units refused', v_r like 'ERR:%at least one unit%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'van'));
  perform pg_temp.chk('AC1 unknown source refused', v_r like 'ERR:%where the products come from%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('warranty_id', v_w3, 'serial', 'X1'))), c_sign, 'warehouse'));
  perform pg_temp.chk('AC1 unit from another sale refused', v_r like 'ERR:%not on this delivery''s sale%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('warranty_id', v_w1, 'serial', '  '))), c_sign, 'warehouse'));
  perform pg_temp.chk('SN warranty unit needs a serial', v_r like 'ERR:%enter the serial number%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('warranty_id', v_w1, 'serial', 'taken'))), c_sign, 'warehouse'));
  perform pg_temp.chk('SN serial already on another active warranty refused (case-insensitive)', v_r like 'ERR:%already on another warranty%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('warranty_id', v_w2, 'serial', 'SN-NEW'))), c_sign, 'warehouse'));
  perform pg_temp.chk('SN operation admin cannot change a set serial', v_r like 'ERR:%already set (SN-OLD)%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1,
    pg_temp.units(jsonb_build_array(jsonb_build_object('warranty_id', v_w1, 'serial', 'A1'), jsonb_build_object('warranty_id', v_w1, 'serial', 'A1'))), c_sign, 'warehouse'));
  perform pg_temp.chk('AC1 same unit twice refused', v_r like 'ERR:%listed twice%', v_r);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1,
    pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2), jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  perform pg_temp.chk('AC1 more units than sold refused', v_r like 'ERR:%2 unit(s)%the sale has 1%', v_r);
  perform pg_temp.chk('AC1 refused attempts left nothing behind (no rows, serials untouched)',
    not exists (select 1 from delivery_handovers where ticket_id = v_tk1)
    and (select serial_no from warranties where id = v_w1) is null and (select serial_no from warranties where id = v_w2) = 'SN-OLD');

  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1,
    pg_temp.units(jsonb_build_array(jsonb_build_object('warranty_id', v_w1, 'serial', ' SN-1 '), jsonb_build_object('warranty_id', v_w2, 'serial', 'sn-old'),
                                    jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  v_j := pg_temp.j(v_r);
  v_h1 := (v_j->>'handover_id')::uuid;
  perform pg_temp.chk('AC1 operation admin hands over 3 units, pending, to the assigned technician',
    v_j->>'status' = 'pending' and (v_j->>'technician_id')::uuid = v_t1 and jsonb_array_length(v_j->'units') = 3, v_r);
  perform pg_temp.chk('SN empty serial filled (trimmed), same serial confirmed (kept as stored), audit row for the fill only',
    (select serial_no from warranties where id = v_w1) = 'SN-1' and (select serial_no from warranties where id = v_w2) = 'SN-OLD'
    and (select count(*) from audit_log where row_id = v_w1 and action = 'warranty_serial_set') = 1
    and (select count(*) from audit_log where row_id = v_w2 and action = 'warranty_serial_set') = 0
    and (select serial from delivery_handover_units where handover_id = v_h1 and warranty_id = v_w2) = 'SN-OLD');
  perform pg_temp.chk('AC1 given_by = office user, office signature stored, nothing moved yet',
    (select given_by from delivery_handovers where id = v_h1) = v_ops and (select staff_sign_url from delivery_handovers where id = v_h1) = c_sign
    and pg_temp.wh(v_org, v_p1) = 10 and pg_temp.wh(v_org, v_p2) = 10
    and (select delivery_picked_up_at from service_tickets where id = v_tk1) is null);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk1, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  perform pg_temp.chk('AC1 second hand-over while one is open refused', v_r like 'ERR:%already handed over%', v_r);

  v_r := pg_temp.try(v_tp2, format('(select count(*) from public.delivery_handovers where id = %L)', v_h1));
  perform pg_temp.chk('SEC another technician cannot see the hand-over', v_r = '0', v_r);
  v_r := pg_temp.try(v_tp1, format('(select count(*) from public.delivery_handover_units u where u.handover_id = %L)', v_h1));
  perform pg_temp.chk('SEC the assigned technician sees his units', v_r = '3', v_r);
  v_r := pg_temp.try(v_sales, format('(select count(*) from public.delivery_handovers where id = %L)', v_h1));
  perform pg_temp.chk('SEC sales admin can read it (ticket detail)', v_r = '1', v_r);

  -- ── DUE ──
  v_r := pg_temp.try(v_ops, format('(select jsonb_agg(to_jsonb(d)) from public.deliveries_due() d where d.ticket_id = %L)', v_tk1));
  perform pg_temp.chk('DUE lists today''s delivery with the pending hand-over and technician',
    v_r <> '<null>' and (pg_temp.j(v_r)->0->>'handover_status') = 'pending' and (pg_temp.j(v_r)->0->>'technician_id')::uuid = v_t1, v_r);

  -- ── AC2: accept ──
  v_r := pg_temp.try(v_tp2, format('public.accept_delivery_handover(%L, %L)', v_h1, c_sign));
  perform pg_temp.chk('AC2 another technician cannot accept', v_r like 'ERR:%not found for this technician%', v_r);
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover(%L, %L)', v_h1, ''));
  perform pg_temp.chk('AC2 technician signature required', v_r like 'ERR:%signature is required%', v_r);
  v_r := pg_temp.try(v_ops, format('public.accept_delivery_handover(%L, %L)', v_h1, c_sign));
  perform pg_temp.chk('AC2 office cannot accept for him', v_r like 'ERR:%only an active technician%', v_r);
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover(%L, %L)', v_h1, c_sign));
  perform pg_temp.chk('AC2 technician accepts', v_r not like 'ERR:%' and pg_temp.j(v_r)->>'status' = 'accepted' and (pg_temp.j(v_r)->>'already')::boolean = false, v_r);
  select delivery_picked_up_at into v_at from service_tickets where id = v_tk1;
  perform pg_temp.chk('AC2 picked-up time/by on the ticket come from the acceptance',
    v_at is not null and (select delivery_picked_up_by from service_tickets where id = v_tk1) = v_tp1
    and (select accepted_at from delivery_handovers where id = v_h1) = v_at);
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover(%L, %L)', v_h1, c_sign));
  perform pg_temp.chk('AC2 accept again (offline replay) = same answer, nothing changes',
    v_r not like 'ERR:%' and (pg_temp.j(v_r)->>'already')::boolean and (select delivery_picked_up_at from service_tickets where id = v_tk1) = v_at, v_r);
  perform pg_temp.chk('AC2 warehouse source: no stock moves at accept (the sale already took it)',
    pg_temp.wh(v_org, v_p1) = 10 and pg_temp.wh(v_org, v_p2) = 10 and pg_temp.held(v_t1, v_p1) = 0
    and not exists (select 1 from inventory_movements where ref_id = v_h1));
  v_r := pg_temp.try(v_ops, format('public.cancel_delivery_handover(%L)', v_h1));
  perform pg_temp.chk('AC2 office cannot cancel an accepted hand-over', v_r like 'ERR:%already accepted%', v_r);
  v_r := pg_temp.try(v_ops, format('(select count(*) from public.deliveries_due() d where d.ticket_id = %L)', v_tk1));
  perform pg_temp.chk('DUE accepted delivery leaves the list', v_r = '0', v_r);

  -- ── OLD ──
  v_r := pg_temp.try(v_tp1, format('public.tech_mark_delivery_picked_up(%L)', v_tk1));
  perform pg_temp.chk('OLD old tap after accept returns the accepted time', v_r not like 'ERR:%' and pg_temp.ts(v_r) = v_at, v_r);
  v_inv3 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
  v_tk2 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv3, v_p2);
  v_r := pg_temp.try(v_tp1, format('public.tech_mark_delivery_picked_up(%L)', v_tk2));
  perform pg_temp.chk('OLD old tap without a hand-over refused with handover_required, nothing recorded',
    v_r like 'ERR:%handover_required%' and (select delivery_picked_up_at from service_tickets where id = v_tk2) is null, v_r);

  -- ── AC3: close gates ──
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk2, v_t1, now() - interval '20 minutes') returning id into v_v;
  v_r := pg_temp.try(v_tp1, format('public.verify_visit_otp(%L, %L, %L, false)', v_org, v_v, ''));
  perform pg_temp.chk('AC3 verify_visit_otp refuses a delivery with no accepted hand-over',
    v_r like 'ERR:%handover_missing%' and (select timer_end from service_visits where id = v_v) is null, v_r);
  v_r := pg_temp.try(v_ops, format('public.admin_override_visit_completion(%L, %L, %L)', v_org, v_v, 'customer away'));
  perform pg_temp.chk('AC3 admin override refuses it too',
    v_r like 'ERR:%handover_missing%' and (select timer_end from service_visits where id = v_v) is null, v_r);
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk1, v_t1, now() - interval '20 minutes') returning id into v_v;
  v_r := pg_temp.try(v_tp1, format('public.verify_visit_otp(%L, %L, %L, false)', v_org, v_v, ''));
  perform pg_temp.chk('AC3 accepted delivery closes', v_r not like 'ERR:%' and (pg_temp.j(v_r)->>'ok')::boolean, v_r);
  -- a non-delivery job is not affected
  insert into service_tickets (org_id, customer_id, type, status, name_of_complaint, invoice_id) values (v_org, v_cust, 'paid', 'assigned', '__TEST_ paid', v_inv3) returning id into v_tk8;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk8, v_t1, now() - interval '2 hours' * (select count(*) from appointments a where a.org_id = v_org), 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk8, v_t1, now() - interval '20 minutes') returning id into v_v;
  v_r := pg_temp.try(v_tp1, format('public.verify_visit_otp(%L, %L, %L, false)', v_org, v_v, ''));
  perform pg_temp.chk('AC3 non-delivery job closes as before', v_r not like 'ERR:%' and (pg_temp.j(v_r)->>'ok')::boolean, v_r);
  -- picked up with the old tap before the migration (no hand-over row): still closes
  update service_tickets set delivery_picked_up_at = now(), delivery_picked_up_by = v_tp1 where id = v_tk2;
  select id into v_v from service_visits where ticket_id = v_tk2;
  v_r := pg_temp.try(v_tp1, format('public.verify_visit_otp(%L, %L, %L, false)', v_org, v_v, ''));
  perform pg_temp.chk('AC3 legacy pick-up (before this migration) still closes', v_r not like 'ERR:%' and (pg_temp.j(v_r)->>'ok')::boolean, v_r);

  -- ── AC4: from technician stock ──
  v_inv4 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
  v_tk3 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv4, v_p2);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk3, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'technician_stock'));
  perform pg_temp.chk('AC4 technician_stock refused when he holds none', v_r like 'ERR:%holds only 0%', v_r);
  -- he received one stand through a normal hand-over (as step A writes it)
  insert into technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty) values (v_org, v_t1, 'product', v_p2, 1);
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id) values (v_org, 'product', v_p2, -1, 'spare_handover', gen_random_uuid(), v_t1);
  update inventory set stock_qty = 9 where org_id = v_org and item_id = v_p2 and location = 'warehouse';
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk3, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2, 'serial', 'ST-9'))), c_sign, 'technician_stock'));
  v_h3 := case when v_r like 'ERR:%' then null else (pg_temp.j(v_r)->>'handover_id')::uuid end;
  perform pg_temp.chk('AC4 technician_stock allowed when he holds it; nothing moves before accept',
    v_h3 is not null and pg_temp.held(v_t1, v_p2) = 1 and pg_temp.wh(v_org, v_p2) = 9, v_r);
  v_inv5 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
  v_tk4 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv5, v_p2);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk4, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'technician_stock'));
  perform pg_temp.chk('AC4 the same unit cannot be promised to a second delivery', v_r like 'ERR:%holds only 1%1 already promised%', v_r);
  v_n := pg_temp.wh(v_org, v_p2) + pg_temp.held(v_t1, v_p2);
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover(%L, %L)', v_h3, c_sign));
  perform pg_temp.chk('AC4 accept: his count -1, warehouse +1, total unchanged',
    v_r not like 'ERR:%' and pg_temp.held(v_t1, v_p2) = 0 and pg_temp.wh(v_org, v_p2) = 10
    and pg_temp.wh(v_org, v_p2) + pg_temp.held(v_t1, v_p2) = v_n, v_r);
  perform pg_temp.chk('AC4 one delivery_from_technician movement (+1, him)',
    (select count(*) from inventory_movements where ref_id = v_h3) = 1
    and (select change_qty from inventory_movements where ref_id = v_h3 and reason = 'delivery_from_technician' and technician_id = v_t1) = 1);
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover(%L, %L)', v_h3, c_sign));
  perform pg_temp.chk('AC4 replay moves nothing again', v_r not like 'ERR:%' and pg_temp.held(v_t1, v_p2) = 0 and pg_temp.wh(v_org, v_p2) = 10
    and (select count(*) from inventory_movements where ref_id = v_h3) = 1, v_r);
  perform pg_temp.chk('LED staff ledger: handed 1, used 1 (delivery), balance 0 = his stock',
    exists (select 1 from technician_spare_ledger l where l.technician_id = v_t1 and l.spare_id = v_p2
            and l.qty_handed_over = 1 and l.qty_used = 1 and l.qty_returned = 0 and l.balance = 0
            and l.qty_handed_over - l.qty_used - l.qty_returned = l.balance));
  v_r := pg_temp.try(v_tp1, '(select jsonb_agg(to_jsonb(m)) from public.my_stock_ledger() m where m.kind = ''delivered'')');
  perform pg_temp.chk('LED my_stock_ledger shows the delivery as -1 delivered',
    v_r not like 'ERR:%' and v_r <> '<null>' and jsonb_array_length(pg_temp.j(v_r)) = 1 and (pg_temp.j(v_r)->0->>'qty')::int = -1, v_r);
  -- accept refused when he no longer holds it
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id) values (v_org, 'product', v_p2, -1, 'spare_handover', gen_random_uuid(), v_t1);
  update technician_stock_levels set stock_qty = 1 where technician_id = v_t1 and item_id = v_p2;
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk4, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'technician_stock'));
  perform pg_temp.chk('AC4 second delivery from stock once he holds another', v_r not like 'ERR:%', v_r);
  update technician_stock_levels set stock_qty = 0 where technician_id = v_t1 and item_id = v_p2;
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover((select id from public.delivery_handovers where ticket_id = %L and status = ''pending''), %L)', v_tk4, c_sign));
  perform pg_temp.chk('AC4 accept refused when he no longer holds it; stays pending, balance never negative',
    v_r like 'ERR:%you hold only 0%' and pg_temp.held(v_t1, v_p2) = 0
    and (select status from delivery_handovers where ticket_id = v_tk4 and status <> 'voided') = 'pending', v_r);

  -- ── AC5: reassignment ──
  select count(*) into v_n from notifications where org_id = v_org and type = 'delivery_handover_voided';
  update appointments set technician_id = v_t2 where ticket_id = v_tk4;
  perform pg_temp.chk('AC5 reassigning a pending hand-over voids it (reassigned), nothing moves, ops + master told',
    (select status || ':' || void_reason from delivery_handovers where ticket_id = v_tk4) = 'voided:reassigned'
    and pg_temp.held(v_t1, v_p2) = 0
    and (select count(*) from notifications where org_id = v_org and type = 'delivery_handover_voided') = v_n + 2
    and exists (select 1 from notifications where org_id = v_org and type = 'delivery_handover_voided' and role = 'master' and ref_id = v_tk4));
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk4, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  perform pg_temp.chk('AC5 new hand-over to the new technician after the void',
    v_r not like 'ERR:%' and (pg_temp.j(v_r)->>'technician_id')::uuid = v_t2, v_r);

  -- Fix round 2026-12-22: a reassignment after accept moves NO stock (the units are sold; a stock-back + step C return
  -- would make the warehouse count a sold unit). The office collects them and hands over again from the warehouse.
  v_n := pg_temp.wh(v_org, v_p2); v_n2 := pg_temp.held(v_t1, v_p2);
  select format('%s/%s/%s/%s', l.qty_handed_over, l.qty_used, l.qty_returned, l.balance) into v_r
  from technician_spare_ledger l where l.technician_id = v_t1 and l.spare_id = v_p2;
  update appointments set technician_id = v_t2 where ticket_id = v_tk3;
  perform pg_temp.chk('AC5 reassigning an accepted hand-over (from his stock): voided, pick-up cleared, no stock moves',
    (select status || ':' || void_reason from delivery_handovers where id = v_h3) = 'voided:reassigned'
    and (select delivery_picked_up_at from service_tickets where id = v_tk3) is null
    and pg_temp.held(v_t1, v_p2) = v_n2 and pg_temp.wh(v_org, v_p2) = v_n
    and (select count(*) from inventory_movements where ref_id = v_h3) = 1, format('held=%s wh=%s', pg_temp.held(v_t1, v_p2), pg_temp.wh(v_org, v_p2)));
  perform pg_temp.chk('AC5 alert (ops + master) says to collect the products and hand over again from the warehouse',
    (select count(*) from notifications where org_id = v_org and type = 'delivery_handover_voided' and ref_id = v_tk3
       and role in ('operation_admin', 'master') and body like '%Collect them%hand them over again from the warehouse%') = 2);
  -- (the fixture above zeroed his balance without a movement to simulate 'no longer holds it', so compare before / after)
  perform pg_temp.chk('LED staff ledger row unchanged by the void (handed / used / returned / balance)',
    (select format('%s/%s/%s/%s', l.qty_handed_over, l.qty_used, l.qty_returned, l.balance)
     from technician_spare_ledger l where l.technician_id = v_t1 and l.spare_id = v_p2) = v_r, v_r);
  -- accepted warehouse hand-over reassigned with the warehouse at 0 (the last units were the ones sold)
  update inventory set stock_qty = 0 where org_id = v_org and item_id = v_p1 and location = 'warehouse';
  update service_tickets set status = 'assigned' where id = v_tk1;
  update appointments set technician_id = v_t2 where ticket_id = v_tk1;
  perform pg_temp.chk('AC5 reassigning an accepted warehouse hand-over with the warehouse at 0: no stock moves, no movement, no recount alert',
    (select status || ':' || void_reason from delivery_handovers where id = v_h1) = 'voided:reassigned'
    and pg_temp.wh(v_org, v_p1) = 0 and pg_temp.held(v_t1, v_p1) = 0
    and not exists (select 1 from inventory_movements where ref_id = v_h1)
    and not exists (select 1 from notifications where org_id = v_org and type = 'warehouse_short_at_handover' and ref_id = v_h1));

  -- ── AC5: ticket / sale cancelled ──
  v_inv6 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
  v_tk6 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv6, v_p2);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk6, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover((select id from public.delivery_handovers where ticket_id = %L), %L)', v_tk6, c_sign));
  v_n := pg_temp.wh(v_org, v_p2); v_n2 := pg_temp.held(v_t1, v_p2);
  -- what cancel_sale does to the sale's open visits
  update service_tickets set status = 'cancelled', cancelled_at = now() where id = v_tk6;
  update appointments set status = 'cancelled', technician_id = null where ticket_id = v_tk6;
  perform pg_temp.chk('AC5 cancelled ticket/sale: accepted hand-over voided (ticket_cancelled), NO stock move (Returns -> Cancellations restocks)',
    (select status || ':' || void_reason from delivery_handovers where ticket_id = v_tk6) = 'voided:ticket_cancelled'
    and pg_temp.wh(v_org, v_p2) = v_n and pg_temp.held(v_t1, v_p2) = v_n2
    and exists (select 1 from notifications where org_id = v_org and type = 'delivery_handover_voided' and ref_id = v_tk6 and body like '%Returns → Cancellations%'));
  v_inv7 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
  v_tk7 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv7, v_p2);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk7, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  select count(*) into v_n from notifications where org_id = v_org and type = 'delivery_handover_voided';
  update service_tickets set status = 'cancelled', cancelled_at = now() where id = v_tk7;
  perform pg_temp.chk('AC5 cancelled ticket with a pending hand-over: voided, no alert (nothing left the office)',
    (select status from delivery_handovers where ticket_id = v_tk7) = 'voided'
    and (select count(*) from notifications where org_id = v_org and type = 'delivery_handover_voided') = v_n);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk7, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  perform pg_temp.chk('AC5 no hand-over on a cancelled job', v_r like 'ERR:%already cancelled%', v_r);
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover((select id from public.delivery_handovers where ticket_id = %L), %L)', v_tk7, c_sign));
  perform pg_temp.chk('AC5 a voided hand-over cannot be accepted (queued old accept fails clearly)', v_r like 'ERR:%cancelled by the office%', v_r);

  -- office cancel of a pending one
  v_inv8 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
  v_tk5 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv8, v_p2);
  v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk5, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
  v_r := pg_temp.try(v_sales, format('public.cancel_delivery_handover((select id from public.delivery_handovers where ticket_id = %L))', v_tk5));
  perform pg_temp.chk('SEC sales admin cannot cancel a hand-over', v_r like 'ERR:%only master or operation admin%', v_r);
  v_r := pg_temp.try(v_ops, format('public.cancel_delivery_handover((select id from public.delivery_handovers where ticket_id = %L))', v_tk5));
  perform pg_temp.chk('AC1 office cancels a pending hand-over (wrong unit) and can hand over again',
    v_r not like 'ERR:%' and pg_temp.j(v_r)->>'status' = 'voided'
    and (select void_reason from delivery_handovers where ticket_id = v_tk5) = 'office_cancelled'
    and pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk5, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse')) not like 'ERR:%', v_r);

  -- ── D5: delivery pay ──
  perform pg_temp.chk('D5 setting defaults to 0 (off)', (select delivery_job_pay from settings where org_id = v_org) = 0);
  begin
    update settings set delivery_job_pay = -1 where org_id = v_org;
    perform pg_temp.chk('D5 negative pay refused', false);
  exception when check_violation then
    perform pg_temp.chk('D5 negative pay refused', true);
  end;
  -- tk2 (delivery) completes with the setting off: nothing earned
  update service_tickets set status = 'completed' where id = v_tk2;
  perform pg_temp.chk('D5 off: no credit', not exists (select 1 from installation_incentive_credits where ticket_id = v_tk2));
  -- AC3: no path completes a delivery whose products were not accepted (create_service_invoice, office screens)
  begin
    update service_tickets set status = 'completed' where id = v_tk5;
    perform pg_temp.chk('AC3 completing a delivery ticket without an accepted hand-over refused', false);
  exception when others then
    perform pg_temp.chk('AC3 completing a delivery ticket without an accepted hand-over refused', sqlerrm like '%handover_missing%', sqlerrm);
  end;
  update settings set delivery_job_pay = 250 where org_id = v_org;
  -- tk5 (delivery) has a technician visit and an accepted hand-over; completing it earns 250
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk5, v_t1, now() - interval '20 minutes');
  v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover((select id from public.delivery_handovers where ticket_id = %L and status = ''pending''), %L)', v_tk5, c_sign));
  update service_tickets set status = 'completed' where id = v_tk5;
  select * into v_cred from installation_incentive_credits where ticket_id = v_tk5;
  perform pg_temp.chk('D5 on: one pending credit of 250 for the technician, no product (installation rates untouched)',
    v_cred.id is not null and v_cred.status = 'pending' and v_cred.amount = 250 and v_cred.unit_amount = 250 and v_cred.qty = 1
    and v_cred.technician_id = v_t1 and v_cred.product_id is null, v_r);
  perform pg_temp.chk('D5 master + operation admin told (one row each)',
    (select count(*) from notifications where org_id = v_org and type = 'installation_credit_pending' and ref_id = v_tk5
       and role in ('master', 'operation_admin')) = 2
    and (select count(distinct role) from notifications where org_id = v_org and type = 'installation_credit_pending' and ref_id = v_tk5) = 2);
  perform pg_temp.chk('D5 one credit per ticket + technician (table unique key)',
    (select count(*) from installation_incentive_credits where ticket_id = v_tk5) = 1);
  -- completed without any technician visit (closed in the office, picked up with the old tap): nothing
  v_tk6 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv8, v_p2);
  update service_tickets set delivery_picked_up_at = now() where id = v_tk6;
  update service_tickets set status = 'completed' where id = v_tk6;
  perform pg_temp.chk('D5 no visit = nothing earned', not exists (select 1 from installation_incentive_credits where ticket_id = v_tk6));
  -- Delivery + Installation (type installation) is paid by the installation charge, not this
  v_tk6 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv8, v_p2, 'installation');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk6, v_t1, now() - interval '20 minutes');
  update service_tickets set delivery_picked_up_at = now() where id = v_tk6;
  update service_tickets set status = 'completed' where id = v_tk6;
  perform pg_temp.chk('D5 combined delivery + installation job gets no delivery pay', not exists (select 1 from installation_incentive_credits where ticket_id = v_tk6));
  -- payroll path: master approves, Compute counts it
  v_r := pg_temp.try(v_master, format('(select count(*) from (select public.approve_installation_credit(%L)) x)', v_cred.id));
  perform pg_temp.chk('D5 master approves the delivery pay like an installation credit',
    v_r = '1' and (select status from installation_incentive_credits where id = v_cred.id) = 'approved', v_r);
  v_r := pg_temp.try(v_master, format('(select count(*) from public.compute_incentives(%L, %L))', v_org, current_date));
  perform pg_temp.chk('D5 approved delivery pay reaches incentives_earned through compute_incentives',
    v_r not like 'ERR:%' and exists (select 1 from incentives_earned where technician_id = v_t1 and credit_source = 'installation_ticket'
      and period = date_trunc('month', current_date)::date and amount >= 250), v_r);

  -- ── Tester additions (2026-12-22): edge cases not covered above ──
  declare
    v_tpx uuid; v_tx uuid; v_inv9 uuid; v_inv10 uuid; v_inv11 uuid; v_inv12 uuid; v_inv13 uuid; v_inv14 uuid;
    v_tk9 uuid; v_tk10 uuid; v_tk11 uuid; v_tk12 uuid; v_tk13 uuid; v_tk14 uuid; v_h9 uuid; v_w12 uuid;
    v_before integer; v_after integer; v_rows integer;
  begin
    v_tpx := pg_temp.mkuser('technician', v_org2);
    insert into technicians (org_id, profile_id, is_active) values (v_org2, v_tpx, true) returning id into v_tx;

    -- an accepted delivery whose own technician starts and finishes the job must NOT be voided
    v_inv9 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
    v_tk9 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv9, v_p2);
    v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk9, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
    v_h9 := case when v_r like 'ERR:%' then null else (pg_temp.j(v_r)->>'handover_id')::uuid end;
    v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover(%L, %L)', v_h9, c_sign));
    update appointments set status = 'in_progress' where ticket_id = v_tk9;
    update service_tickets set status = 'in_progress' where id = v_tk9;
    perform pg_temp.chk('AC5-NOVOID same technician starting the job (appointment + ticket in_progress) keeps the accepted hand-over and pick-up',
      (select status from delivery_handovers where id = v_h9) = 'accepted'
      and (select delivery_picked_up_at from service_tickets where id = v_tk9) is not null, v_r);
    v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk9, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
    perform pg_temp.chk('AC1 accepted hand-over blocks a second one', v_r like 'ERR:%already handed over%', v_r);

    -- SEC cross-org / other technician
    v_r := pg_temp.try(v_ops2, format('public.cancel_delivery_handover(%L)', v_h9));
    perform pg_temp.chk('SEC other org cannot cancel a hand-over', v_r like 'ERR:%hand-over not found%', v_r);
    v_r := pg_temp.try(v_tpx, format('public.accept_delivery_handover(%L, %L)', v_h9, c_sign));
    perform pg_temp.chk('SEC other-org technician cannot accept', v_r like 'ERR:%not found for this technician%', v_r);
    v_r := pg_temp.try(v_tpx, format('(select count(*) from public.delivery_handovers where id = %L)', v_h9));
    perform pg_temp.chk('SEC other-org technician cannot see the hand-over', v_r = '0', v_r);
    v_r := pg_temp.try(v_tp2, format('(select count(*) from public.delivery_handover_units where handover_id = %L)', v_h9));
    perform pg_temp.chk('SEC another technician cannot see the units', v_r = '0', v_r);
    v_r := pg_temp.try(v_ops2, format('(select count(*) from public.deliveries_due() d where d.ticket_id in (%L, %L))', v_tk4, v_tk5));
    perform pg_temp.chk('SEC/DUE other org''s deliveries are not listed', v_r = '0', v_r);
    v_r := pg_temp.try(v_tp2, format('public.tech_mark_delivery_picked_up(%L)', v_tk9));
    perform pg_temp.chk('OLD old tap by a technician not on the job refused', v_r like 'ERR:%not assigned to you%', v_r);

    -- AC1: no technician yet
    v_inv10 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
    insert into service_tickets (org_id, customer_id, product_id, type, status, name_of_complaint, invoice_id, includes_delivery)
      values (v_org, v_cust, v_p2, 'delivery', 'open', '__TEST_ delivery', v_inv10, true) returning id into v_tk10;
    insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk10, now(), 'scheduled');
    v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk10, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
    perform pg_temp.chk('AC1 refused until a technician is assigned', v_r like 'ERR:%assign a technician%', v_r);
    v_r := pg_temp.try(v_ops, format('(select jsonb_agg(to_jsonb(d)) from public.deliveries_due() d where d.ticket_id = %L)', v_tk10));
    perform pg_temp.chk('DUE unassigned delivery is listed with no technician',
      v_r <> '<null>' and v_r not like 'ERR:%' and (pg_temp.j(v_r)->0->>'technician_id') is null, v_r);

    -- AC5: sale already cancelled (bill cancelled) -> no hand-over
    v_inv11 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
    v_tk11 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv11, v_p2);
    begin
      perform set_config('app.sale_cancel', '1', true);
      update invoices set cancelled_at = now() where id = v_inv11;
      perform set_config('app.sale_cancel', '', true);
      v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk11, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
    exception when others then
      v_r := 'FIXTURE: ' || sqlerrm;
    end;
    perform set_config('app.sale_cancel', '', true);
    perform pg_temp.chk('AC5 hand-over refused when the sale is cancelled', v_r like 'ERR:%missing or cancelled%', v_r);

    -- SN: master may change a serial already set (set_warranty_serial rule), audited with the old value
    v_inv12 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p1, 'qty', 1)));
    insert into warranties (org_id, customer_id, product_id, start_date, expiry_date, invoice_id, serial_no)
      values (v_org, v_cust, v_p1, current_date, current_date + 365, v_inv12, 'M-OLD') returning id into v_w12;
    v_tk12 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv12, v_p1);
    v_r := pg_temp.try(v_master, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk12, pg_temp.units(jsonb_build_array(jsonb_build_object('warranty_id', v_w12, 'serial', 'M-NEW'))), c_sign, 'warehouse'));
    perform pg_temp.chk('SN master changes a set serial at hand-over; audit keeps the old one',
      v_r not like 'ERR:%' and (select serial_no from warranties where id = v_w12) = 'M-NEW'
      and exists (select 1 from audit_log where row_id = v_w12 and action = 'warranty_serial_set' and before->>'serial_no' = 'M-OLD' and after->>'serial_no' = 'M-NEW'), v_r);

    -- DUE: a delivery scheduled in two days is not due today
    v_inv13 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
    v_tk13 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv13, v_p2);
    update appointments set scheduled_at = now() + interval '2 days' where ticket_id = v_tk13;
    v_r := pg_temp.try(v_ops, format('(select count(*) from public.deliveries_due() d where d.ticket_id = %L)', v_tk13));
    perform pg_temp.chk('DUE a future delivery is not listed yet', v_r = '0', v_r);

    -- LED: the reassignment void adds nothing to his own movements (only the accept's -1 delivered)
    v_r := pg_temp.try(v_tp1, format('(select string_agg(m.kind || m.qty, '','') from public.my_stock_ledger() m where m.ref_id = %L)', v_h3));
    perform pg_temp.chk('LED my_stock_ledger shows only the delivery (-1 delivered) for a voided-after-accept hand-over', v_r = 'delivered-1', v_r);

    -- D5 setting bounds + master only
    begin
      update settings set delivery_job_pay = 100001 where org_id = v_org;
      perform pg_temp.chk('D5 pay above 100000 refused', false);
    exception when check_violation then
      perform pg_temp.chk('D5 pay above 100000 refused', true);
    end;
    begin
      perform pg_temp.as_user(v_ops);
      update settings set delivery_job_pay = 999 where org_id = v_org;
      get diagnostics v_rows = row_count;
      perform pg_temp.as_pg();
    exception when others then
      perform pg_temp.as_pg();
      v_rows := 0;
    end;
    perform pg_temp.chk('D5 operation admin cannot change the delivery pay (master only)',
      v_rows = 0 and (select delivery_job_pay from settings where org_id = v_org) = 250, 'rows=' || v_rows);

    -- AC4 invariant: undoing an accepted hand-over on reassignment must not create stock (warehouse at 0 = the last unit
    -- was the one sold).
    update inventory set stock_qty = 0 where org_id = v_org and item_id = v_p1 and location = 'warehouse';
    v_inv14 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p1, 'qty', 1)));
    v_tk14 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv14, v_p1);
    v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk14, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p1))), c_sign, 'warehouse'));
    v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover((select id from public.delivery_handovers where ticket_id = %L and status = ''pending''), %L)', v_tk14, c_sign));
    v_before := pg_temp.wh(v_org, v_p1) + pg_temp.held(v_t1, v_p1);
    update appointments set technician_id = v_t2 where ticket_id = v_tk14;
    v_after := pg_temp.wh(v_org, v_p1) + pg_temp.held(v_t1, v_p1);
    perform pg_temp.chk('AC4-INV reassignment undo keeps warehouse + his stock unchanged even with the warehouse at 0',
      v_after = v_before, format('before=%s after=%s', v_before, v_after));

    -- REL: a break / check-out release (_release_unstarted_jobs) keeps a delivery whose products he accepted; a
    -- delivery not yet accepted is still released (its pending hand-over is voided as reassigned).
    v_inv14 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
    v_tk14 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv14, v_p2);
    v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk14, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
    v_r := pg_temp.try(v_tp1, format('public.accept_delivery_handover((select id from public.delivery_handovers where ticket_id = %L and status = ''pending''), %L)', v_tk14, c_sign));
    v_inv13 := pg_temp.sale(v_org, v_cust, jsonb_build_array(jsonb_build_object('item_id', v_p2, 'qty', 1)));
    v_tk13 := pg_temp.dtk(v_org, v_cust, v_t1, v_inv13, v_p2);
    v_r := pg_temp.try(v_ops, format('public.create_delivery_handover(%L, %s, %L, %L)', v_tk13, pg_temp.units(jsonb_build_array(jsonb_build_object('product_id', v_p2))), c_sign, 'warehouse'));
    -- on a lunch break, so the engine does not hand the released job straight back to him
    insert into technician_breaks (id, org_id, technician_id, kind, started_at) values (gen_random_uuid(), v_org, v_t1, 'lunch', now() - interval '90 minutes');
    perform public._release_unstarted_jobs(v_t1, 'long lunch break');
    perform pg_temp.chk('REL long break keeps an accepted delivery with him (hand-over accepted, pick-up kept, appointment his)',
      (select status from delivery_handovers where ticket_id = v_tk14 and status <> 'voided') = 'accepted'
      and (select delivery_picked_up_at from service_tickets where id = v_tk14) is not null
      and (select technician_id from appointments where ticket_id = v_tk14) = v_t1);
    perform pg_temp.chk('REL long break still releases a delivery he has not accepted (pending hand-over voided as reassigned)',
      (select technician_id from appointments where ticket_id = v_tk13) is distinct from v_t1
      and exists (select 1 from delivery_handovers where ticket_id = v_tk13 and status = 'voided' and void_reason = 'reassigned'));
  end;

  select count(*) filter (where line like 'PASS%'), count(*) filter (where line like 'FAIL%') into v_pass, v_fail from pg_temp.res;
  raise exception 'RESULTS: % passed, % failed%', v_pass, v_fail, E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
