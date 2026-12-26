-- DB tests for 20270311100000_tech_stock_own_stock_switch (build-docs/features/technician-stock.md, step 1.2).
-- Run after the migration body, in ONE request. Self-contained (own pg_temp helpers); ends in RAISE so everything
-- rolls back. Names: OFF / ON = the master switch, ALERT = one alert per bill, CAP = installation cap, REPLAY = a bill
-- already on record, AC = feature acceptance criteria.
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_tp1 uuid; v_tp2 uuid; v_t1 uuid; v_t2 uuid;
  v_cust uuid; v_addr uuid; v_brand uuid; v_model uuid; v_p1 uuid; v_p2 uuid;
  v_s_van uuid; v_s_wh uuid; v_s_zero uuid; v_inv_s uuid; v_inv_other uuid;
  v_v1 uuid; v_v2 uuid; v_v3 uuid; v_v4a uuid; v_v4b uuid; v_v5 uuid; v_v6 uuid; v_v7 uuid;
  v_tk1 uuid; v_tk2 uuid; v_tk3 uuid; v_tk4 uuid; v_tk5 uuid;
  v_r text; v_body text; v_n integer; v_inv_count integer; v_left integer; v_err text;
  v_pass integer; v_fail integer;
  -- tester additions (edge cases / AC mapping)
  v_sa uuid; v_v8 uuid; v_v9 uuid; v_v10 uuid; v_v11 uuid; v_v12 uuid; v_v13a uuid; v_v13b uuid; v_v14 uuid;
  v_tk10 uuid; v_tk12 uuid; v_tk14 uuid; v_inv_dup uuid; v_r2 text;
  c_sig constant text := 'uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date,jsonb';
begin
  create temp table if not exists res (n serial, line text);
  create or replace function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
  begin insert into pg_temp.res(line) values (case when coalesce(p_ok, false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
  create or replace function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
  declare v uuid := gen_random_uuid();
  begin
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
    insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role, p_role::public.user_role, true)
      on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id;
    return v;
  end $f$;
  create or replace function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
  begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
  create or replace function pg_temp.as_pg() returns void language plpgsql as $f$
  begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
  -- One open job: ticket + in-progress appointment + open visit for the technician. Returns the visit id.
  create or replace function pg_temp.job(p_org uuid, p_cust uuid, p_addr uuid, p_tech uuid, p_type text, p_product uuid, p_invoice uuid) returns uuid language plpgsql as $f$
  declare v_tk uuid; v_v uuid;
  begin
    insert into public.service_tickets (org_id, customer_id, address_id, product_id, type, status, unlisted_product_name, name_of_complaint, invoice_id)
      values (p_org, p_cust, p_addr, p_product, p_type::public.ticket_type, 'assigned', case when p_product is null then 'RO' end, '__TEST_ own stock job', p_invoice)
      returning id into v_tk;
    insert into public.appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (p_org, v_tk, p_tech, now() - interval '1 hour', 'in_progress');
    insert into public.service_visits (org_id, ticket_id, technician_id, timer_start) values (p_org, v_tk, p_tech, now() - interval '30 minutes') returning id into v_v;
    return v_v;
  end $f$;
  -- The technician's bill, as the phone sends it (service 0, no GST, cash). Returns the result or 'ERR: <message>'.
  create or replace function pg_temp.bill(p_uid uuid, p_org uuid, p_visit uuid, p_spares jsonb, p_custom jsonb default '[]', p_inst jsonb default '[]') returns text language plpgsql as $f$
  declare v jsonb;
  begin
    perform pg_temp.as_user(p_uid);
    v := public.create_service_invoice(p_org, p_visit, 0, 0, p_spares, 'cash', null, null, true, null, p_inst, null, true, null, p_custom);
    perform pg_temp.as_pg();
    return v::text;
  exception when others then
    perform pg_temp.as_pg();
    return 'ERR: ' || sqlerrm;
  end $f$;
  -- Same as bill but NOT chargeable (free visit: catalogue spares priced 0).
  create or replace function pg_temp.bill_free(p_uid uuid, p_org uuid, p_visit uuid, p_spares jsonb) returns text language plpgsql as $f$
  declare v jsonb;
  begin
    perform pg_temp.as_user(p_uid);
    v := public.create_service_invoice(p_org, p_visit, 0, 0, p_spares, 'cash', null, null, false, null, '[]'::jsonb, null, true, null, '[]'::jsonb);
    perform pg_temp.as_pg();
    return v::text;
  exception when others then
    perform pg_temp.as_pg();
    return 'ERR: ' || sqlerrm;
  end $f$;
  create or replace function pg_temp.held(p_tech uuid, p_id uuid) returns integer language sql as $f$
    select coalesce((select stock_qty from public.technician_stock_levels where technician_id = p_tech and item_id = p_id), 0) $f$;
  create or replace function pg_temp.wh(p_org uuid, p_id uuid) returns integer language sql as $f$
    select stock_qty from public.inventory where org_id = p_org and item_id = p_id and location = 'warehouse' $f$;
  create or replace function pg_temp.sp(p_id uuid, p_qty integer) returns jsonb language sql as $f$
    select jsonb_build_object('spare_id', p_id, 'qty', p_qty) $f$;

  -- ── fixtures ──
  insert into organizations (name) values ('__TEST_tech_own_stock') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_tp1 := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_tp1, true, 480) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_tp2, true, 480) returning id into v_t2;
  insert into customers (org_id, name) values (v_org, '__TEST_ own stock cust') returning id into v_cust;
  insert into addresses (org_id, customer_id) values (v_org, v_cust) returning id into v_addr;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO unit', 'ro', v_brand, v_model, 10000) returning id into v_p1;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ Softener', 'ro', v_brand, v_model, 20000) returning id into v_p2;
  -- van: technician 1 holds 3; wh: warehouse 5 only; zero: no stock anywhere
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ van', 300, 180) returning id into v_s_van;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ wh', 200, 120) returning id into v_s_wh;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ zero', 100, 60) returning id into v_s_zero;
  insert into inventory (org_id, item_type, item_id, location, stock_qty) values (v_org, 'spare', v_s_wh, 'warehouse', 5)
    on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  insert into technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty) values (v_org, v_t1, 'spare', v_s_van, 3);
  -- source sale: 2 x RO unit (+ 1 softener, a different product)
  insert into invoices (org_id, customer_id, type, subtotal, gst, total, amount_paid, payment_status)
    values (v_org, v_cust, 'product', 40000, 0, 40000, 40000, 'paid') returning id into v_inv_s;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price) values
    (v_org, v_inv_s, 'product', v_p1, 2, 10000), (v_org, v_inv_s, 'product', v_p2, 1, 20000);
  -- a sale with no RO unit line at all
  insert into invoices (org_id, customer_id, type, subtotal, gst, total, amount_paid, payment_status)
    values (v_org, v_cust, 'product', 20000, 0, 20000, 20000, 'paid') returning id into v_inv_other;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price) values (v_org, v_inv_other, 'product', v_p2, 4, 5000);

  -- ── grants ──
  perform pg_temp.chk('grants: installation_units_left executable by authenticated, not anon; definer with search_path',
    has_function_privilege('authenticated', 'public.installation_units_left(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.installation_units_left(uuid)', 'execute')
    and (select p.prosecdef and p.proconfig::text like '%search_path=public%' from pg_proc p where p.oid = 'public.installation_units_left(uuid)'::regprocedure));
  perform pg_temp.chk('grants: _installation_units_left and the source-invoice trigger function are internal (no authenticated / anon)',
    not has_function_privilege('authenticated', 'public._installation_units_left(uuid)', 'execute')
    and not has_function_privilege('anon', 'public._installation_units_left(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._service_ticket_source_invoice()', 'execute'));
  perform pg_temp.chk('grants: one create_service_invoice, same signature, authenticated + service_role yes, anon no, definer',
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'create_service_invoice') = 1
    and has_function_privilege('authenticated', format('public.create_service_invoice(%s)', c_sig), 'execute')
    and has_function_privilege('service_role', format('public.create_service_invoice(%s)', c_sig), 'execute')
    and not has_function_privilege('anon', format('public.create_service_invoice(%s)', c_sig), 'execute')
    and (select p.prosecdef from pg_proc p where p.oid = format('public.create_service_invoice(%s)', c_sig)::regprocedure));

  -- ── switch: default OFF, master-only ──
  perform pg_temp.chk('switch: default OFF', (select technicians_own_stock_only = false from settings where org_id = v_org));
  perform pg_temp.as_user(v_ops);
  update settings set technicians_own_stock_only = true where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.chk('switch: operation_admin cannot turn it on (RLS settings_write_master)', (select technicians_own_stock_only = false from settings where org_id = v_org));
  perform pg_temp.as_user(v_tp1);
  update settings set technicians_own_stock_only = true where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.chk('switch: technician cannot turn it on', (select technicians_own_stock_only = false from settings where org_id = v_org));
  perform pg_temp.as_user(v_tp1);
  select count(*) into v_n from settings where org_id = v_org and technicians_own_stock_only = false;
  perform pg_temp.as_pg();
  perform pg_temp.chk('switch: technician can read it (cached offline with settings)', v_n = 1, v_n::text);
  perform pg_temp.as_user(v_master);
  update settings set technicians_own_stock_only = true where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.chk('switch: master can turn it on', (select technicians_own_stock_only from settings where org_id = v_org));
  update settings set technicians_own_stock_only = false where org_id = v_org;

  -- ── OFF: today's order kept, ONE alert per bill to operation_admin AND master ──
  v_v1 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'paid', null, null);
  select ticket_id into v_tk1 from service_visits where id = v_v1;
  v_r := pg_temp.bill(v_tp1, v_org, v_v1,
    jsonb_build_array(pg_temp.sp(v_s_van, 1), pg_temp.sp(v_s_wh, 1), pg_temp.sp(v_s_zero, 1)),
    jsonb_build_array(jsonb_build_object('name', '__TEST_ Hand tap', 'qty', 1, 'price', 50)));
  perform pg_temp.chk('OFF bill with own + warehouse + no-stock + typed spare goes through, total 650',
    v_r not like 'ERR%' and (select total = 650 from invoices where id = (v_r::jsonb ->> 'invoice_id')::uuid), v_r);
  perform pg_temp.chk('OFF own stock first (van 3 -> 2), then warehouse (5 -> 4), no-stock spare takes nothing',
    pg_temp.held(v_t1, v_s_van) = 2 and pg_temp.wh(v_org, v_s_wh) = 4
    and exists (select 1 from inventory_movements where ref_id = v_v1 and item_id = v_s_van and reason = 'service_use_van')
    and exists (select 1 from inventory_movements where ref_id = v_v1 and item_id = v_s_wh and reason = 'service_use_shortfall')
    and not exists (select 1 from inventory_movements where item_id = v_s_zero));
  select count(*) into v_n from notifications where org_id = v_org and type = 'spare_not_own_stock';
  perform pg_temp.chk('ALERT exactly one per role for the bill (operation_admin + master), ref = ticket',
    v_n = 2
    and exists (select 1 from notifications where org_id = v_org and type = 'spare_not_own_stock' and role = 'operation_admin' and ref_id = v_tk1)
    and exists (select 1 from notifications where org_id = v_org and type = 'spare_not_own_stock' and role = 'master' and ref_id = v_tk1), v_n::text);
  select body into v_body from notifications where org_id = v_org and type = 'spare_not_own_stock' and role = 'master';
  perform pg_temp.chk('ALERT lists every line not from own stock (warehouse, no stock, typed) and not the own-stock line',
    v_body like '%1 x __TEST_ wh (taken from the warehouse)%'
    and v_body like '%1 x __TEST_ zero (no stock recorded, nothing taken - correct its stock)%'
    and v_body like '%1 x __TEST_ Hand tap at Rs 50.00 (not in inventory)%'
    and v_body not like '%__TEST_ van%', v_body);
  perform pg_temp.chk('ALERT old per-line / per-type alerts are no longer written',
    not exists (select 1 from notifications where org_id = v_org and type in ('spare_use_shortfall', 'spare_billed_no_stock', 'custom_spare_billed')));

  v_v2 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'paid', null, null);
  select ticket_id into v_tk2 from service_visits where id = v_v2;
  v_r := pg_temp.bill(v_tp1, v_org, v_v2, jsonb_build_array(pg_temp.sp(v_s_van, 1)));
  perform pg_temp.chk('ALERT none when every spare came from own stock (van 2 -> 1)',
    v_r not like 'ERR%' and pg_temp.held(v_t1, v_s_van) = 1
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock') = 2, v_r);

  v_r := pg_temp.bill(v_tp1, v_org, v_v1,
    jsonb_build_array(pg_temp.sp(v_s_van, 1), pg_temp.sp(v_s_wh, 1), pg_temp.sp(v_s_zero, 1)),
    jsonb_build_array(jsonb_build_object('name', '__TEST_ Hand tap', 'qty', 1, 'price', 50)));
  perform pg_temp.chk('REPLAY (OFF) same bill again: already_completed, no second alert, no stock moved',
    (v_r::jsonb ->> 'already_completed')::boolean and not (v_r::jsonb ->> 'conflict')::boolean
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock') = 2
    and pg_temp.held(v_t1, v_s_van) = 1 and pg_temp.wh(v_org, v_s_wh) = 4, v_r);

  -- ── ON: own stock only ──
  update settings set technicians_own_stock_only = true where org_id = v_org;
  v_v3 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'paid', null, null);
  select ticket_id into v_tk3 from service_visits where id = v_v3;
  update technician_stock_levels set stock_qty = 2 where technician_id = v_t1 and item_id = v_s_van;
  select count(*) into v_inv_count from invoices where org_id = v_org;

  v_r := pg_temp.bill(v_tp1, v_org, v_v3, jsonb_build_array(pg_temp.sp(v_s_van, 3)));
  perform pg_temp.chk('ON more than held refused, naming the spare and his quantity',
    v_r like 'ERR: %only spares from your own stock can be billed; __TEST_ van - you hold 2, this bill needs 3%', v_r);
  v_r := pg_temp.bill(v_tp1, v_org, v_v3, jsonb_build_array(pg_temp.sp(v_s_van, 1), pg_temp.sp(v_s_van, 2)));
  perform pg_temp.chk('ON same spare on two lines is summed (1 + 2 > 2) and refused',
    v_r like 'ERR: %__TEST_ van - you hold 2, this bill needs 3%', v_r);
  v_r := pg_temp.bill(v_tp1, v_org, v_v3, jsonb_build_array(pg_temp.sp(v_s_wh, 1)));
  perform pg_temp.chk('ON a spare he does not hold is refused (no warehouse fallback)',
    v_r like 'ERR: %__TEST_ wh - you hold 0, this bill needs 1%', v_r);
  v_r := pg_temp.bill(v_tp1, v_org, v_v3, jsonb_build_array(pg_temp.sp(v_s_zero, 1)));
  perform pg_temp.chk('ON a spare with no stock anywhere is refused (no billed-with-no-stock)',
    v_r like 'ERR: %__TEST_ zero - you hold 0, this bill needs 1%', v_r);
  v_r := pg_temp.bill(v_tp1, v_org, v_v3, jsonb_build_array(pg_temp.sp(v_s_van, 1)),
    jsonb_build_array(jsonb_build_object('name', '__TEST_ Hand tap', 'qty', 1, 'price', 50)));
  perform pg_temp.chk('ON a spare typed by hand is refused, named', v_r like 'ERR: %remove the spares not in inventory (__TEST_ Hand tap)%', v_r);
  perform pg_temp.chk('ON refusals wrote nothing (no bill, job open, stock and warehouse unchanged, no alert)',
    (select count(*) from invoices where org_id = v_org) = v_inv_count
    and (select status <> 'completed' from service_tickets where id = v_tk3)
    and pg_temp.held(v_t1, v_s_van) = 2 and pg_temp.wh(v_org, v_s_wh) = 4
    and not exists (select 1 from service_spares_used where visit_id = v_v3)
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock') = 2);

  v_r := pg_temp.bill(v_tp1, v_org, v_v3, jsonb_build_array(pg_temp.sp(v_s_van, 2)));
  perform pg_temp.chk('ON a bill fully covered by own stock goes through: van 2 -> 0, own-stock movement only, no alert',
    v_r not like 'ERR%' and pg_temp.held(v_t1, v_s_van) = 0
    and exists (select 1 from inventory_movements where ref_id = v_v3 and reason = 'service_use_van' and change_qty = -2)
    and not exists (select 1 from inventory_movements where ref_id = v_v3 and reason <> 'service_use_van')
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock') = 2, v_r);

  v_r := pg_temp.bill(v_tp1, v_org, v_v1,
    jsonb_build_array(pg_temp.sp(v_s_van, 1), pg_temp.sp(v_s_wh, 1), pg_temp.sp(v_s_zero, 1)),
    jsonb_build_array(jsonb_build_object('name', '__TEST_ Hand tap', 'qty', 1, 'price', 50)));
  perform pg_temp.chk('REPLAY (ON) a bill made while OFF (warehouse + typed spare) still replays: already_completed, no conflict',
    v_r not like 'ERR%' and (v_r::jsonb ->> 'already_completed')::boolean and not (v_r::jsonb ->> 'conflict')::boolean, v_r);

  v_v7 := pg_temp.job(v_org, v_cust, v_addr, v_t2, 'paid', null, null);
  v_r := pg_temp.bill(v_tp2, v_org, v_v7, '[]'::jsonb);
  perform pg_temp.chk('ON a bill with no spares is not affected', v_r not like 'ERR%', v_r);

  -- ON edge: only HIS stock counts; another technician holding the spare does not cover the bill.
  update technician_stock_levels set stock_qty = 2 where technician_id = v_t1 and item_id = v_s_van;
  v_v8 := pg_temp.job(v_org, v_cust, v_addr, v_t2, 'paid', null, null);
  v_r := pg_temp.bill(v_tp2, v_org, v_v8, jsonb_build_array(pg_temp.sp(v_s_van, 1)));
  perform pg_temp.chk('ON edge another technician''s stock never counts (t2 holds 0, t1 holds 2): refused, t1 untouched',
    v_r like 'ERR: %__TEST_ van - you hold 0, this bill needs 1%' and pg_temp.held(v_t1, v_s_van) = 2, v_r);
  update appointments set status = 'completed' where ticket_id = (select ticket_id from service_visits where id = v_v8);

  -- ON edge: a free (not chargeable) visit prices spares at 0 but still needs his own stock.
  v_v9 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'paid', null, null);
  v_r := pg_temp.bill_free(v_tp1, v_org, v_v9, jsonb_build_array(pg_temp.sp(v_s_wh, 1)));
  perform pg_temp.chk('ON edge free visit: a spare he does not hold is still refused, warehouse untouched',
    v_r like 'ERR: %__TEST_ wh - you hold 0, this bill needs 1%' and pg_temp.wh(v_org, v_s_wh) = 4, v_r);
  v_r := pg_temp.bill_free(v_tp1, v_org, v_v9, jsonb_build_array(pg_temp.sp(v_s_van, 1)));
  perform pg_temp.chk('ON edge free visit from own stock goes through at Rs 0: van 2 -> 1, no alert',
    v_r not like 'ERR%' and pg_temp.held(v_t1, v_s_van) = 1
    and (select total = 0 from invoices where id = (v_r::jsonb ->> 'invoice_id')::uuid)
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock') = 2, v_r);
  update settings set technicians_own_stock_only = false where org_id = v_org;

  -- ── OFF edges ──
  -- Partly held (holds 1, needs 2): the live rule takes the whole line from the warehouse (no split); alert says so.
  insert into inventory (org_id, item_type, item_id, location, stock_qty) values (v_org, 'spare', v_s_van, 'warehouse', 5)
    on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  v_v10 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'paid', null, null);
  select ticket_id into v_tk10 from service_visits where id = v_v10;
  v_r := pg_temp.bill(v_tp1, v_org, v_v10, jsonb_build_array(pg_temp.sp(v_s_van, 2)));
  perform pg_temp.chk('OFF edge partly held (1 of 2): own stock untouched, warehouse 5 -> 3, one alert per role naming it',
    v_r not like 'ERR%' and pg_temp.held(v_t1, v_s_van) = 1 and pg_temp.wh(v_org, v_s_van) = 3
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock' and ref_id = v_tk10) = 2
    and exists (select 1 from notifications where org_id = v_org and type = 'spare_not_own_stock' and ref_id = v_tk10 and role = 'master'
                  and body like '%2 x __TEST_ van (taken from the warehouse)%'), v_r);
  -- Two typed spares on one bill: still ONE alert per role, both lines listed.
  v_v14 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'paid', null, null);
  select ticket_id into v_tk14 from service_visits where id = v_v14;
  v_r := pg_temp.bill(v_tp1, v_org, v_v14, '[]'::jsonb,
    jsonb_build_array(jsonb_build_object('name', '__TEST_ Clip', 'qty', 2, 'price', 10), jsonb_build_object('name', '__TEST_ Pipe', 'qty', 1, 'price', 40)));
  perform pg_temp.chk('ALERT two typed spares on one bill -> one alert per role (not per line), both listed',
    v_r not like 'ERR%'
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock' and ref_id = v_tk14 and role = 'operation_admin') = 1
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock' and ref_id = v_tk14 and role = 'master') = 1
    and exists (select 1 from notifications where org_id = v_org and ref_id = v_tk14 and type = 'spare_not_own_stock'
                  and body like '%2 x __TEST_ Clip at Rs 10.00 (not in inventory)%' and body like '%1 x __TEST_ Pipe at Rs 40.00 (not in inventory)%'), v_r);

  -- ── CAP: installation units per sale <= units sold on it (1 per ticket when no sale) ──
  -- Ticket 4: sale has 2 x RO unit. An earlier visit already logged 1.
  v_v4a := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'installation', v_p1, v_inv_s);
  select ticket_id into v_tk4 from service_visits where id = v_v4a;
  update service_visits set timer_end = now() - interval '20 minutes' where id = v_v4a;
  insert into installations_logged (org_id, visit_id, technician_id, product_id, qty) values (v_org, v_v4a, v_t1, v_p1, 1);
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk4, v_t1, now() - interval '10 minutes') returning id into v_v4b;

  perform pg_temp.as_user(v_tp1);
  v_left := public.installation_units_left(v_tk4);
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP units left for the job''s technician = sold 2 - logged 1 = 1', v_left = 1, coalesce(v_left::text, 'null'));
  perform pg_temp.as_user(v_ops);
  v_left := public.installation_units_left(v_tk4);
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP ops staff can read units left', v_left = 1, coalesce(v_left::text, 'null'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp2); perform public.installation_units_left(v_tk4);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP another technician cannot read it', v_err like '%ticket not found%', coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_ops);
  v_left := public.installation_units_left(v_tk2);
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP not an installation ticket -> null (no cap)', v_left is null, coalesce(v_left::text, 'null'));

  v_r := pg_temp.bill(v_tp1, v_org, v_v4b, '[]'::jsonb, '[]'::jsonb, jsonb_build_array(jsonb_build_object('product_id', v_p1, 'qty', 2)));
  perform pg_temp.chk('CAP multi-visit: 1 earlier + 2 now > 2 sold is refused, clear message',
    v_r like 'ERR: %2 installed unit(s) of __TEST_ RO unit on this bill, but only 1 more can be logged for this sale%', v_r);
  perform pg_temp.chk('CAP refusal wrote nothing (still 1 unit logged, ticket open)',
    (select coalesce(sum(il.qty), 0) from installations_logged il join service_visits v on v.id = il.visit_id where v.ticket_id = v_tk4) = 1
    and (select status <> 'completed' from service_tickets where id = v_tk4));
  v_r := pg_temp.bill(v_tp1, v_org, v_v4b, '[]'::jsonb, '[]'::jsonb, jsonb_build_array(jsonb_build_object('product_id', v_p1, 'qty', 1)));
  perform pg_temp.chk('CAP up to the sold quantity goes through (1 + 1 = 2)',
    v_r not like 'ERR%' and (select coalesce(sum(il.qty), 0) from installations_logged il join service_visits v on v.id = il.visit_id where v.ticket_id = v_tk4) = 2, v_r);
  perform pg_temp.chk('CAP billing replaces invoice_id with the service bill but keeps source_invoice_id = the sale',
    (select invoice_id <> v_inv_s and source_invoice_id = v_inv_s from service_tickets where id = v_tk4));

  -- Ticket 5: no sale linked -> cap 1; another product on the same job is not capped.
  v_v5 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'installation', v_p1, null);
  select ticket_id into v_tk5 from service_visits where id = v_v5;
  perform pg_temp.as_user(v_tp1);
  v_left := public.installation_units_left(v_tk5);
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP no sale linked -> 1 unit left', v_left = 1, coalesce(v_left::text, 'null'));
  v_r := pg_temp.bill(v_tp1, v_org, v_v5, '[]'::jsonb, '[]'::jsonb, jsonb_build_array(jsonb_build_object('product_id', v_p1, 'qty', 2)));
  perform pg_temp.chk('CAP no sale linked: 2 units refused', v_r like 'ERR: %2 installed unit(s) of __TEST_ RO unit%only 1 more can be logged%', v_r);
  v_r := pg_temp.bill(v_tp1, v_org, v_v5, '[]'::jsonb, '[]'::jsonb,
    jsonb_build_array(jsonb_build_object('product_id', v_p1, 'qty', 1), jsonb_build_object('product_id', v_p2, 'qty', 3)));
  perform pg_temp.chk('CAP no sale linked: 1 unit goes through; another product on the job is not capped', v_r not like 'ERR%', v_r);

  -- Ticket 6: the linked sale has no line for this product -> cap 1.
  v_v6 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'installation', v_p1, v_inv_other);
  perform pg_temp.chk('CAP linked sale without this product -> cap 1',
    public._installation_units_left((select ticket_id from service_visits where id = v_v6)) = 1);

  update appointments set status = 'completed' where ticket_id = (select ticket_id from service_visits where id = v_v6);

  -- CAP edge: the same product on two lines of one bill is summed.
  v_v11 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'installation', v_p1, null);
  v_r := pg_temp.bill(v_tp1, v_org, v_v11, '[]'::jsonb, '[]'::jsonb,
    jsonb_build_array(jsonb_build_object('product_id', v_p1, 'qty', 1), jsonb_build_object('product_id', v_p1, 'qty', 1)));
  perform pg_temp.chk('CAP edge same product on two lines of one bill is summed (1 + 1 > 1, no sale) -> refused',
    v_r like 'ERR: %2 installed unit(s) of __TEST_ RO unit%only 1 more can be logged%', v_r);
  update appointments set status = 'completed' where ticket_id = (select ticket_id from service_visits where id = v_v11);

  -- CAP edge: units logged before the cap existed never make "units left" negative.
  v_v12 := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'installation', v_p1, null);
  select ticket_id into v_tk12 from service_visits where id = v_v12;
  insert into installations_logged (org_id, visit_id, technician_id, product_id, qty) values (v_org, v_v12, v_t1, v_p1, 3);
  perform pg_temp.as_user(v_ops);
  v_left := public.installation_units_left(v_tk12);
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP edge already over the cap -> 0 units left, never negative', v_left = 0, coalesce(v_left::text, 'null'));
  update appointments set status = 'completed' where ticket_id = v_tk12;

  -- CAP access: sales admin is neither the job's technician nor ops staff.
  v_sa := pg_temp.mkuser('sales_admin', v_org);
  v_err := null;
  begin perform pg_temp.as_user(v_sa); perform public.installation_units_left(v_tk4);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP access sales admin cannot read units left', v_err like '%ticket not found%', coalesce(v_err, 'no error'));

  -- REPLAY an installation bill already on record (ticket 4's invoice_id now points at the service bill, so a re-check of
  -- the cap would wrongly refuse): plain replay, nothing new logged.
  v_r := pg_temp.bill(v_tp1, v_org, v_v4b, '[]'::jsonb, '[]'::jsonb, jsonb_build_array(jsonb_build_object('product_id', v_p1, 'qty', 1)));
  perform pg_temp.chk('REPLAY installation bill on record: already_completed, no conflict, still 2 units logged',
    v_r not like 'ERR%' and (v_r::jsonb ->> 'already_completed')::boolean and not (v_r::jsonb ->> 'conflict')::boolean
    and (select coalesce(sum(il.qty), 0) from installations_logged il join service_visits v on v.id = il.visit_id where v.ticket_id = v_tk4) = 2, v_r);

  -- CAP edge (incentive leak): create_sale makes ONE installation ticket per cart line, and the cart allows the same
  -- product on two lines. Sale = 2 x RO unit on two lines -> two tickets; together they must not log more than 2.
  insert into invoices (org_id, customer_id, type, subtotal, gst, total, amount_paid, payment_status)
    values (v_org, v_cust, 'product', 20000, 0, 20000, 20000, 'paid') returning id into v_inv_dup;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price) values
    (v_org, v_inv_dup, 'product', v_p1, 1, 10000), (v_org, v_inv_dup, 'product', v_p1, 1, 10000);
  v_v13a := pg_temp.job(v_org, v_cust, v_addr, v_t1, 'installation', v_p1, v_inv_dup);
  v_v13b := pg_temp.job(v_org, v_cust, v_addr, v_t2, 'installation', v_p1, v_inv_dup);
  perform pg_temp.as_user(v_ops);
  v_left := public.installation_units_left((select ticket_id from service_visits where id = v_v13b));
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP sale-wide: before any bill each sibling ticket shows the sale''s 2 units left', v_left = 2, coalesce(v_left::text, 'null'));
  v_r := pg_temp.bill(v_tp1, v_org, v_v13a, '[]'::jsonb, '[]'::jsonb, jsonb_build_array(jsonb_build_object('product_id', v_p1, 'qty', 2)));
  perform pg_temp.as_user(v_tp2);
  v_left := public.installation_units_left((select ticket_id from service_visits where id = v_v13b));
  perform pg_temp.as_pg();
  perform pg_temp.chk('CAP sale-wide: once the first ticket logged 2 (and was billed), the sibling shows 0 left', v_left = 0, coalesce(v_left::text, 'null'));
  v_r2 := pg_temp.bill(v_tp2, v_org, v_v13b, '[]'::jsonb, '[]'::jsonb, jsonb_build_array(jsonb_build_object('product_id', v_p1, 'qty', 2)));
  perform pg_temp.chk('CAP edge two installation tickets from one sale (same product on 2 lines, 2 sold) cannot log 4 units together',
    v_r not like 'ERR%' and v_r2 like 'ERR: %2 installed unit(s) of __TEST_ RO unit on this bill, but only 0 more can be logged for this sale%'
    and (select coalesce(sum(il.qty), 0) from installations_logged il join service_visits v on v.id = il.visit_id
         join service_tickets st on st.id = v.ticket_id where st.source_invoice_id = v_inv_dup) = 2, v_r || ' / ' || v_r2);

  -- ── AC10 no balance negative ──
  perform pg_temp.chk('AC10 no negative balances',
    not exists (select 1 from inventory where org_id = v_org and stock_qty < 0)
    and not exists (select 1 from technician_stock_levels where org_id = v_org and stock_qty < 0));

  select count(*) filter (where line like 'PASS%'), count(*) filter (where line like 'FAIL%') into v_pass, v_fail from pg_temp.res;
  raise exception 'RESULTS: % passed, % failed%', v_pass, v_fail, E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
