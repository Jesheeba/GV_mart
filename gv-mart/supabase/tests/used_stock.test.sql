-- DB tests for 20270209100000_used_stock (build-docs/features/used-stock.md, acceptance criteria AC1-AC5). Run in the SAME
-- request as the migration body (rehearsal) or alone after apply. Throwaway __TEST_ organisation only; ends in RAISE so
-- everything rolls back. Every sale uses its own customer: a sale cancellation groups bills by customer + created_at, and
-- now() is the same for the whole transaction.
create temp table res (n serial, line text);
grant all on res to public;
grant usage on sequence res_n_seq to public;
do $g$ begin execute format('alter default privileges in schema %s grant execute on functions to public', pg_my_temp_schema()::regnamespace); end $g$;
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
create function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role, p_role::public.user_role, true)
    on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id;
  return v;
end $f$;
create function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
create function pg_temp.as_pg() returns void language plpgsql as $f$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
create function pg_temp.sale(p_master uuid, p_org uuid, p_cust uuid, p_cart jsonb) returns jsonb language plpgsql as $f$
declare r jsonb;
begin
  perform pg_temp.as_user(p_master);
  begin
    r := public.create_sale(p_org, p_cust, p_cart);
  exception when others then
    r := jsonb_build_object('error', sqlerrm);
  end;
  perform pg_temp.as_pg();
  return r;
end $f$;
-- run one statement as a user: its single value as text, or 'ERR: <message>' (the statement's writes roll back on error)
create function pg_temp.run(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  perform pg_temp.as_user(p_uid);
  begin
    execute p_sql into v;
    v := coalesce(nullif(v, ''), 'ok'); -- a void function gives ''
  exception when others then
    v := 'ERR: ' || sqlerrm;
  end;
  perform pg_temp.as_pg();
  return v;
end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_sales uuid; v_ops uuid; v_tech uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid; v_c4 uuid; v_c5 uuid; v_other_c uuid;
  v_brand uuid; v_model uuid; v_ro uuid; v_spa uuid; v_spb uuid; v_other_spare uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_base jsonb; r jsonb; v text; v_n int;
  v_s1 jsonb; v_s2 jsonb; v_u1 used_units; v_u2 used_units; v_m1 uuid; v_m2 uuid; v_m3 uuid; v_m4 uuid;
  v_inv invoices; v_b3 uuid; v_cancel uuid;
begin
  insert into organizations (name) values ('__TEST_used_stock') returning id into v_org;
  insert into organizations (name) values ('__TEST_used_stock_other') returning id into v_org2;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, prices_include_gst = false, discount_admin_max = 10, discount_tech_max = 10 where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_tech := pg_temp.mkuser('technician', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ us c1', '5551400001') returning id into v_c1;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ us c2', '5551400002') returning id into v_c2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ us c3', '5551400003') returning id into v_c3;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ us c4', '5551400004') returning id into v_c4;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ us c5', '5551400005') returning id into v_c5;
  insert into customers (org_id, name, mobile) values (v_org2, '__TEST_ us other', '5551400009') returning id into v_other_c;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_ro;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ membrane', 300, 100) returning id into v_spa;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ pump', 900, 400) returning id into v_spb; -- no stock row
  insert into spares (org_id, name, price) values (v_org2, '__TEST_ other spare', 10) returning id into v_other_spare;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse'), (v_org, 'spare', v_spa, 5, 'warehouse');
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
              'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)));

  -- AC1 collected trade-in -> exactly one Received unit with its cost
  v_s1 := pg_temp.sale(v_sales, v_org, v_c1, v_base || jsonb_build_object('exchange', jsonb_build_object('description', 'Kent old', 'serial', 'K-1', 'condition', 'working', 'value', 2000)));
  v_s2 := pg_temp.sale(v_sales, v_org, v_c2, v_base || jsonb_build_object('exchange', jsonb_build_object('description', 'Aqua old', 'condition', 'not_working', 'value', 1500)));
  perform pg_temp.chk('setup: two exchange sales', not v_s1 ? 'error' and not v_s2 ? 'error', coalesce(v_s1 ->> 'error', v_s2 ->> 'error', ''));
  perform pg_temp.chk('AC1 awaiting collection -> no unit yet', not exists (select 1 from used_units where org_id = v_org));
  v := pg_temp.run(v_sales, format('select public.record_old_unit_collection(%L, true)', v_s1 ->> 'trade_in_id'));
  v := v || pg_temp.run(v_sales, format('select public.record_old_unit_collection(%L, true)', v_s2 ->> 'trade_in_id'));
  select * into v_u1 from used_units where trade_in_id = (v_s1 ->> 'trade_in_id')::uuid;
  select * into v_u2 from used_units where trade_in_id = (v_s2 ->> 'trade_in_id')::uuid;
  perform pg_temp.chk('AC1 collected -> Received unit: source exchange, description, serial, condition, cost = exchange value, collector',
    v_u1.status = 'received' and v_u1.source = 'exchange' and v_u1.description = 'Kent old' and v_u1.serial = 'K-1'
    and v_u1.condition = 'working' and v_u1.cost_basis = 2000 and v_u1.created_by = v_sales and v_u2.cost_basis = 1500, v);
  perform pg_temp.chk('AC1 history starts with Received', (select count(*) = 1 and bool_and(to_status = 'received' and from_status is null) from used_unit_events where unit_id = v_u1.id));
  update trade_ins set status = 'awaiting_collection', collected_at = null where id = v_u1.trade_in_id;
  update trade_ins set status = 'collected', collected_at = now() where id = v_u1.trade_in_id;
  perform pg_temp.chk('edge: collected twice / replayed -> still one unit', (select count(*) = 1 from used_units where trade_in_id = v_u1.trade_in_id));

  -- add by hand
  v := pg_temp.run(v_tech, $s$select public.add_used_unit('Walk-in RO', 'working', 800)$s$);
  perform pg_temp.chk('add: a technician can''t', v like 'ERR:%only office staff%', v);
  v := pg_temp.run(v_ops, $s$select public.add_used_unit('  ', 'working', 800)$s$);
  perform pg_temp.chk('add: no description -> refused', v like 'ERR:%describe the unit%', v);
  v := pg_temp.run(v_ops, $s$select public.add_used_unit('Walk-in RO', 'shiny', 800)$s$);
  perform pg_temp.chk('add: bad condition -> refused', v like 'ERR:%choose the condition%', v);
  v := pg_temp.run(v_ops, $s$select public.add_used_unit('Walk-in RO', 'working', -1)$s$);
  perform pg_temp.chk('add: negative price paid -> refused', v like 'ERR:%0 or more%', v);
  v := pg_temp.run(v_ops, format('select public.add_used_unit(%L, %L, 800, null, %L)', 'Walk-in RO', 'working', gen_random_uuid()));
  perform pg_temp.chk('add: unknown product -> refused', v like 'ERR:%product not found%', v);
  v_m1 := pg_temp.run(v_ops, format('select public.add_used_unit(%L, %L, 800, %L, %L, %L)', ' Walk-in RO ', 'working', ' W-9 ', v_ro, 'bought at counter'))::uuid;
  v_m2 := pg_temp.run(v_sales, $s$select public.add_used_unit('Strip me', 'parts_only', 0)$s$)::uuid;
  v_m3 := pg_temp.run(v_sales, $s$select public.add_used_unit('Part-paid one', 'working', 1000)$s$)::uuid;
  v_m4 := pg_temp.run(v_sales, $s$select public.add_used_unit('GST one', 'working', 1000)$s$)::uuid;
  perform pg_temp.chk('add: ops staff adds a manual unit, trimmed, received, cost, product, notes',
    (select source = 'manual' and status = 'received' and description = 'Walk-in RO' and serial = 'W-9' and cost_basis = 800
            and product_id = v_ro and notes = 'bought at counter' and created_by = v_ops from used_units where id = v_m1));

  -- AC2 refurbish: parts out of the warehouse at cost, refused when short
  v := pg_temp.run(v_ops, format('select public.add_used_unit_parts(%L, %L)', v_u2.id, jsonb_build_array(jsonb_build_object('spare_id', v_spa, 'qty', 1))));
  perform pg_temp.chk('AC2 parts before Start refurbish -> refused', v like 'ERR:%this unit is received, not refurbishing%', v);
  v := pg_temp.run(v_tech, format('select public.start_used_refurbish(%L)', v_u2.id));
  perform pg_temp.chk('refurbish: a technician can''t', v like 'ERR:%only office staff%', v);
  v := pg_temp.run(v_ops, format('select public.start_used_refurbish(%L, %L)', v_u2.id, 'Bench 2'));
  perform pg_temp.chk('refurbish: ops starts it', v = 'ok' and (select status = 'refurbishing' from used_units where id = v_u2.id), v);
  v := pg_temp.run(v_ops, format('select public.add_used_unit_parts(%L, %L)', v_u2.id, '[]'));
  perform pg_temp.chk('AC2 no parts -> refused', v like 'ERR:%at least one spare%', v);
  v := pg_temp.run(v_ops, format('select public.add_used_unit_parts(%L, %L)', v_u2.id, jsonb_build_array(jsonb_build_object('spare_id', v_spa, 'qty', 0))));
  perform pg_temp.chk('AC2 qty 0 -> refused', v like 'ERR:%quantity from 1 to 999%', v);
  v := pg_temp.run(v_ops, format('select public.add_used_unit_parts(%L, %L)', v_u2.id, jsonb_build_array(jsonb_build_object('spare_id', v_other_spare, 'qty', 1))));
  perform pg_temp.chk('AC2 another org''s spare -> refused', v like 'ERR:%spare not found%', v);
  v := pg_temp.run(v_ops, format('select public.add_used_unit_parts(%L, %L, %L)', v_u2.id, jsonb_build_array(jsonb_build_object('spare_id', v_spa, 'qty', 2)), 'new membrane'));
  perform pg_temp.chk('AC2 2 membranes at cost 100 -> returns 200, stock 5 -> 3, unit refurb cost 200',
    v = '200.00' and (select stock_qty = 3 from inventory where org_id = v_org and item_id = v_spa and location = 'warehouse')
    and (select refurb_cost = 200 from used_units where id = v_u2.id), v);
  perform pg_temp.chk('AC2 movement + part row + history note',
    (select count(*) = 1 from inventory_movements where ref_id = v_u2.id and item_id = v_spa and change_qty = -2 and reason = 'used_unit_refurb')
    and (select count(*) = 1 from used_unit_parts where unit_id = v_u2.id and direction = 'used' and qty = 2 and unit_cost = 100)
    and exists (select 1 from used_unit_events where unit_id = v_u2.id and note like 'Spares fitted: 2 × __TEST_ membrane (cost 200.00) — new membrane'));
  v := pg_temp.run(v_ops, format('select public.add_used_unit_parts(%L, %L)', v_u2.id,
         jsonb_build_array(jsonb_build_object('spare_id', v_spa, 'qty', 1), jsonb_build_object('spare_id', v_spa, 'qty', 3))));
  perform pg_temp.chk('AC2 short (1 + 3 > 3 left) -> refused with what we have, nothing taken',
    v like 'ERR:%not enough __TEST_ membrane in the warehouse (need 3, have 2)%'
    and (select stock_qty = 3 from inventory where org_id = v_org and item_id = v_spa and location = 'warehouse')
    and (select refurb_cost = 200 from used_units where id = v_u2.id), v);
  v := pg_temp.run(v_ops, format('select public.add_used_unit_parts(%L, %L)', v_u2.id, jsonb_build_array(jsonb_build_object('spare_id', v_spb, 'qty', 1))));
  perform pg_temp.chk('AC2 spare with no stock row -> refused (have 0)', v like 'ERR:%need 1, have 0%', v);

  -- ready
  v := pg_temp.run(v_ops, format('select public.mark_used_unit_ready(%L, 0)', v_u2.id));
  perform pg_temp.chk('ready: price 0 -> refused', v like 'ERR:%more than 0%', v);
  v := pg_temp.run(v_ops, format('select public.mark_used_unit_ready(%L, 4000, 61)', v_u2.id));
  perform pg_temp.chk('ready: warranty 61 months -> refused', v like 'ERR:%0 to 60 months%', v);
  v := pg_temp.run(v_ops, format('select public.mark_used_unit_ready(%L, 4000)', v_m3));
  perform pg_temp.chk('ready: straight from Received, warranty defaults to Settings (3)',
    v = 'ok' and (select status = 'ready' and resale_price = 4000 and warranty_months = 3 from used_units where id = v_m3), v);
  v := pg_temp.run(v_ops, format('select public.mark_used_unit_ready(%L, 4000, 6)', v_u2.id));
  v := v || pg_temp.run(v_ops, format('select public.mark_used_unit_ready(%L, 3999, 6)', v_u2.id));
  perform pg_temp.chk('ready: custom warranty 6, re-price while Ready',
    (select status = 'ready' and resale_price = 3999 and warranty_months = 6 from used_units where id = v_u2.id), v);
  v := pg_temp.run(v_sales, format('select public.mark_used_unit_ready(%L, 1000)', v_m4));

  -- AC3 sell
  v := pg_temp.run(v_ops, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c3, '{"payment_method":"cash"}'));
  perform pg_temp.chk('AC3 ops staff can''t sell', v like 'ERR:%only master or sales admin%', v);
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_m1, v_c3, '{"payment_method":"cash"}'));
  perform pg_temp.chk('AC3 a unit that isn''t Ready -> refused', v like 'ERR:%this unit is received, not ready%', v);
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_other_c, '{"payment_method":"cash"}'));
  perform pg_temp.chk('AC3 another org''s customer -> refused', v like 'ERR:%customer not found%', v);
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c3, '{"payment_method":"cash","price":0}'));
  perform pg_temp.chk('AC3 price 0 -> refused', v like 'ERR:%more than 0%', v);
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c3, '{}'));
  perform pg_temp.chk('AC3 no payment method -> refused', v like 'ERR:%payment method is required%', v);
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c3, '{"payment_method":"transfer","txn_id":"U1"}'));
  perform pg_temp.chk('AC3 transfer without description -> refused', v like 'ERR:%transaction ID and description%', v);
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c3, '{"payment_method":"card","txn_id":"R1","payment_description":"12"}'));
  perform pg_temp.chk('AC3 card without 4 digits -> refused by the existing bill rule', v like 'ERR:%last 4 digits%', v);
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c3, '{"payment_method":"cash","amount_paid":5000}'));
  perform pg_temp.chk('AC3 paid more than the bill -> refused', v like 'ERR:%amount paid must be 0 to 4718.82%', v);
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c3, '{"payment_method":"cash","amount_paid":1000}'));
  perform pg_temp.chk('AC3 part-paid without a follow-up date -> refused', v like 'ERR:%follow-up date is required%', v);
  perform pg_temp.chk('AC3 refusals left no bill', not exists (select 1 from invoices where customer_id = v_c3));

  r := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c3, '{"payment_method":"cash"}'))::jsonb;
  v_b3 := (r ->> 'invoice_id')::uuid;
  select * into v_inv from invoices where id = v_b3;
  perform pg_temp.chk('AC3 bill: product type, 3999 + 18% GST 719.82 = 4718.82, paid in full, sold by the seller, no stock lines',
    v_inv.type = 'product' and v_inv.subtotal = 3999 and v_inv.gst = 719.82 and v_inv.total = 4718.82 and v_inv.amount_paid = 4718.82
    and v_inv.payment_status = 'paid' and v_inv.sold_by = v_sales and v_inv.customer_id = v_c3
    and not exists (select 1 from invoice_items where invoice_id = v_b3), coalesce(r::text, ''));
  perform pg_temp.chk('AC3 unit Sold: bill link, sold_at, warranty until today + 6 months',
    (select status = 'sold' and sold_invoice_id = v_b3 and sold_at is not null and warranty_until = (v_today + interval '6 months')::date
       from used_units where id = v_u2.id));
  v := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_u2.id, v_c4, '{"payment_method":"cash"}'));
  perform pg_temp.chk('AC3 can''t be sold twice', v like 'ERR:%this unit is sold, not ready%', v);

  r := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_m3, v_c4,
         jsonb_build_object('payment_method', 'cash', 'amount_paid', 1000, 'payment_followup_date', v_today + 3)))::jsonb;
  perform pg_temp.chk('AC3 part-paid -> partial bill + follow-up task for the seller and the master',
    (select payment_status = 'partial' and amount_paid = 1000 and total = 4720 from invoices where id = (r ->> 'invoice_id')::uuid)
    and (select count(*) = 2 and bool_and(due_date = v_today + 3 and title like 'Collect 3720.00 from __TEST_ us c4%')
              and bool_or(assignee_id = v_sales) and bool_or(assignee_id = v_master)
           from tasks where ref_type = 'invoice_payment_followup' and ref_id = (r ->> 'invoice_id')::uuid), coalesce(r::text, ''));
  r := pg_temp.run(v_sales, format('select public.sell_used_unit(%L, %L, %L)', v_m4, v_c5,
         '{"payment_method":"card","txn_id":"R9","payment_description":"4242","gst_inclusive":true,"price":1180}'))::jsonb;
  perform pg_temp.chk('AC3 GST-inclusive card sale: 1180 incl. 180 GST, price overrides Ready price, warranty 3 months',
    (select subtotal = 1180 and gst = 180 and total = 1180 and gst_inclusive and payment_method = 'card' and txn_id = 'R9'
       from invoices where id = (r ->> 'invoice_id')::uuid)
    and (select resale_price = 1180 and warranty_until = (v_today + interval '3 months')::date from used_units where id = v_m4), coalesce(r::text, ''));

  -- AC4 scrap / strip, final
  v := pg_temp.run(v_ops, format('select public.scrap_used_unit(%L, %L)', v_m1, 'Rusty'));
  perform pg_temp.chk('AC4 ops can''t scrap', v like 'ERR:%only master or sales admin%', v);
  v := pg_temp.run(v_sales, format('select public.scrap_used_unit(%L, %L)', v_m1, ' '));
  perform pg_temp.chk('AC4 scrap without a reason -> refused', v like 'ERR:%give the reason%', v);
  v := pg_temp.run(v_sales, format('select public.scrap_used_unit(%L, %L)', v_m1, 'Body cracked'));
  perform pg_temp.chk('AC4 scrapped + history', v = 'ok' and (select status = 'scrapped' from used_units where id = v_m1)
    and exists (select 1 from used_unit_events where unit_id = v_m1 and to_status = 'scrapped' and note = 'Scrapped: Body cracked' and actor_id = v_sales), v);
  v := pg_temp.run(v_sales, format('select public.mark_used_unit_ready(%L, 100)', v_m1));
  v := v || ' | ' || pg_temp.run(v_sales, format('select public.strip_used_unit(%L, %L)', v_m1, 'x'));
  perform pg_temp.chk('AC4 scrapped is final (no ready / strip)', v like 'ERR:%this unit is scrapped%| ERR:%this unit is scrapped%', v);
  v := pg_temp.run(v_sales, format('select public.strip_used_unit(%L, %L, %L)', v_m2, 'Dead board',
         jsonb_build_array(jsonb_build_object('spare_id', v_spa, 'qty', 4), jsonb_build_object('spare_id', v_spb, 'qty', 1))));
  perform pg_temp.chk('AC4 strip: membranes 3 -> 7, pump gets a new stock row of 1, movements, harvested rows at no cost',
    v = 'ok' and (select stock_qty = 7 from inventory where org_id = v_org and item_id = v_spa and location = 'warehouse')
    and (select stock_qty = 1 from inventory where org_id = v_org and item_id = v_spb and location = 'warehouse')
    and (select count(*) = 2 from inventory_movements where ref_id = v_m2 and reason = 'used_unit_harvest' and change_qty > 0)
    and (select count(*) = 2 and bool_and(direction = 'harvested' and unit_cost = 0) from used_unit_parts where unit_id = v_m2)
    and (select status = 'parts_harvested' and refurb_cost = 0 from used_units where id = v_m2), v);
  v := pg_temp.run(v_sales, format('select public.start_used_refurbish(%L)', v_m2));
  perform pg_temp.chk('AC4 stripped is final', v like 'ERR:%this unit is parts harvested%', v);

  -- AC5 cancellations
  -- (b2) c2's exchange sale cancelled after its old unit (u2) was sold -> master payout task, unit stays sold
  perform pg_temp.as_user(v_sales);
  v_cancel := public.request_sale_cancellation((v_s2 ->> 'product_invoice_id')::uuid, 'Changed mind');
  perform pg_temp.as_user(v_master);
  perform public.approve_sale_cancellation(v_cancel, null, 'cash');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 exchange unit already sold -> master task "Pay … 1500.00 for the exchanged old unit", unit stays sold',
    (select count(*) = 1 and bool_and(assignee_id = v_master and title like 'Pay __TEST_ us c2 1500.00 for the exchanged old unit%' and due_date = v_today)
       from tasks where ref_type = 'used_unit_exchange_payout' and ref_id = v_u2.id)
    and (select status = 'sold' from used_units where id = v_u2.id));
  -- (a) the refurbished unit's own bill cancelled -> back to Ready
  perform pg_temp.as_user(v_sales);
  v_cancel := public.request_sale_cancellation(v_b3, 'Customer returned it');
  perform pg_temp.as_user(v_master);
  perform public.approve_sale_cancellation(v_cancel, null, 'cash');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 used-unit bill cancelled -> unit Ready again, sale link + warranty cleared, history',
    (select status = 'ready' and sold_invoice_id is null and sold_at is null and warranty_until is null and resale_price = 3999 from used_units where id = v_u2.id)
    and exists (select 1 from used_unit_events where unit_id = v_u2.id and from_status = 'sold' and to_status = 'ready' and note like 'Sale cancelled%'));
  -- (b1) c1's exchange sale cancelled while we still hold its unit -> returned to the customer, master told
  perform pg_temp.as_user(v_sales);
  v_cancel := public.request_sale_cancellation((v_s1 ->> 'product_invoice_id')::uuid, 'Wrong model');
  perform pg_temp.as_user(v_master);
  perform public.approve_sale_cancellation(v_cancel, null, 'cash');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 exchange unit still held -> returned to customer + master notification, no payout task',
    (select status = 'returned_to_customer' from used_units where id = v_u1.id)
    and exists (select 1 from notifications where org_id = v_org and type = 'used_unit_return' and ref_id = v_u1.id)
    and not exists (select 1 from tasks where ref_type = 'used_unit_exchange_payout' and ref_id = v_u1.id));
  v := pg_temp.run(v_sales, format('select public.mark_used_unit_ready(%L, 100)', v_u1.id));
  perform pg_temp.chk('AC5 returned unit is final', v like 'ERR:%this unit is returned to customer%', v);

  -- security
  perform pg_temp.as_user(v_tech);
  select count(*) into v_n from used_units;
  perform pg_temp.as_user(v_sales);
  perform pg_temp.chk('RLS: technician sees no used stock, office staff see their org''s',
    v_n = 0 and (select count(*) = 6 from used_units) and (select count(*) > 0 from used_unit_events) and (select count(*) > 0 from used_unit_parts), v_n::text);
  perform pg_temp.as_pg();
  perform pg_temp.chk('grants: 7 RPCs for authenticated, not anon; tables read-only for clients; helpers not callable',
    (select bool_and(has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
       ('add_used_unit', 'start_used_refurbish', 'add_used_unit_parts', 'mark_used_unit_ready', 'sell_used_unit', 'scrap_used_unit', 'strip_used_unit'))
    and (select count(*) = 7 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
       ('add_used_unit', 'start_used_refurbish', 'add_used_unit_parts', 'mark_used_unit_ready', 'sell_used_unit', 'scrap_used_unit', 'strip_used_unit'))
    and (select bool_and(not has_function_privilege('authenticated', p.oid, 'execute'))
       from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '\_used\_unit%' or p.proname like '\_trg\_%used\_unit%'))
    and has_table_privilege('authenticated', 'public.used_units', 'select') and not has_table_privilege('authenticated', 'public.used_units', 'insert')
    and not has_table_privilege('authenticated', 'public.used_unit_parts', 'update') and not has_table_privilege('anon', 'public.used_units', 'select'));
  perform pg_temp.chk('no table pair gets a second FK (no ambiguous embeds)',
    not exists (select 1 from pg_constraint where contype = 'f'
                  and conrelid in ('public.used_units'::regclass, 'public.used_unit_events'::regclass, 'public.used_unit_parts'::regclass)
                group by conrelid, confrelid having count(*) > 1));
  perform pg_temp.chk('create_sale untouched: one overload',
    (select count(*) = 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_sale'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
