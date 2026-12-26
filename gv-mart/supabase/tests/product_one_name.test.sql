-- DB tests for migration 20270304100000_product_one_name (build-docs/features/product-one-name.md).
-- Run in its own transaction after the migration; ends in RAISE so everything rolls back. Throwaway __TEST_ orgs only.
create temp table res (n serial, line text);
grant all on res to public;
grant usage on sequence res_n_seq to public;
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

create function pg_temp.fails(p_sql text, p_state text) returns boolean language plpgsql as $f$
begin execute p_sql; return false; exception when others then return sqlstate = p_state; end $f$;

-- live revokes PUBLIC execute by default, and these run as the test users too
grant execute on function pg_temp.chk(text, boolean, text), pg_temp.as_user(uuid), pg_temp.as_pg(), pg_temp.fails(text, text) to public;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_sales uuid; v_ops uuid; v_tech uuid; v_cust uuid; v_off uuid;
  v_kent uuid; v_kentpro uuid; v_model uuid; v_p jsonb; v_p2 jsonb; v_s jsonb; v_id uuid; v_old uuid; v_cat2 uuid; r record; n int;
begin
  insert into organizations (name) values ('__TEST_onename_a') returning id into v_org;
  insert into organizations (name) values ('__TEST_onename_b') returning id into v_org2;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org); v_tech := pg_temp.mkuser('technician', v_org);
  v_cust := pg_temp.mkuser('customer', v_org);  v_off := pg_temp.mkuser('sales_admin', v_org);
  update profiles set is_active = false where id = v_off;
  insert into brands (org_id, name, category) values (v_org, 'Kent', 'ro') returning id into v_kent;
  insert into brands (org_id, name, category) values (v_org, 'Kent Pro', 'ro') returning id into v_kentpro;
  insert into brands (org_id, name, category) values (v_org2, 'Othbrand', 'ro');

  -- old UI: both ids sent -> untouched
  insert into models (org_id, brand_id, name) values (v_org, v_kent, 'Grand') returning id into v_model;
  insert into products (org_id, brand_id, model_id, name, category, price) values (v_org, v_kent, v_model, 'Plain RO', 'ro', 100) returning id into v_old;
  select * into r from products where id = v_old;
  perform pg_temp.chk('insert with brand+model keeps them', r.brand_id = v_kent and r.model_id = v_model);

  perform pg_temp.as_user(v_sales);
  v_p := public.quick_add_item('product', '  Grand   Plus KENT ', 8000, '8421', 'ro');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 sales_admin adds a product; name tidied', v_p->>'name' = 'Grand Plus KENT');
  perform pg_temp.chk('AC1 brand found in the name (any case)', (v_p->>'brand_id')::uuid = v_kent);
  perform pg_temp.chk('AC1 model = full name', (select name = 'Grand Plus KENT' and brand_id = v_kent from models where id = (v_p->>'model_id')::uuid));
  perform pg_temp.chk('warranty defaults to 12, active', (v_p->>'warranty_months')::int = 12 and (v_p->>'is_active')::boolean);
  perform pg_temp.chk('AC6 no stock row without opening stock', not exists (select 1 from inventory where item_id = (v_p->>'id')::uuid));

  perform pg_temp.as_user(v_ops);
  v_p2 := public.quick_add_item('product', 'Aqua Kent Pro 12L', 9000, null, 'ro');
  v_s := public.quick_add_item('spare', 'Membrane 80', 250);
  perform pg_temp.as_pg();
  perform pg_temp.chk('longest brand wins', (v_p2->>'brand_id')::uuid = v_kentpro);
  perform pg_temp.chk('AC4 operation_admin adds a spare', exists (select 1 from spares where id = (v_s->>'id')::uuid and org_id = v_org and price = 250));

  perform pg_temp.as_user(v_master);
  v_p := public.quick_add_item('product', 'Kentish Softener', 5000, null, 'ro', null, 24, 3);
  v_p2 := public.quick_add_item('product', 'Othbrand 500', 5000, null, 'ro');
  perform pg_temp.as_pg();
  perform pg_temp.chk('brand must be a whole word; else placeholder', (select name = 'RO (spreadsheet import)' and org_id = v_org from brands where id = (v_p->>'brand_id')::uuid));
  perform pg_temp.chk('another org''s brand is never used; placeholder reused', v_p2->>'brand_id' = v_p->>'brand_id');
  perform pg_temp.chk('master opening stock + movement', (select stock_qty = 3 and location = 'warehouse' from inventory where item_id = (v_p->>'id')::uuid)
    and (select change_qty = 3 from inventory_movements where item_id = (v_p->>'id')::uuid));

  -- Masters form (direct insert as master, no brand/model)
  perform pg_temp.as_user(v_master);
  insert into products (org_id, name, category, price) values (v_org, 'Kent Masters One', 'ro', 100) returning id into v_id;
  update products set name = 'Masters One' where id = v_id;
  perform pg_temp.as_pg();
  select p.name, b.name as brand, m.name as model into r from products p join brands b on b.id = p.brand_id join models m on m.id = p.model_id where p.id = v_id;
  perform pg_temp.chk('master direct insert, then rename: brand + model follow the name', r.brand like '%(spreadsheet import)' and r.model = 'Masters One');
  select count(*) into n from models where org_id = v_org and name = 'Kent Masters One';
  perform pg_temp.chk('rename reuses the model row', n = 0);
  update products set price = 200 where id = v_old;
  select * into r from products where id = v_old;
  perform pg_temp.chk('price edit leaves brand/model alone', r.brand_id = v_kent and r.model_id = v_model);
  insert into products (org_id, brand_id, model_id, name, category, price) values (v_org, v_kent, v_model, 'Second RO', 'ro', 100);
  update products set name = 'Plain RO Kent' where id = v_old;
  perform pg_temp.chk('shared model is not renamed', (select name = 'Grand' from models where id = v_model) and (select model_id <> v_model and brand_id = v_kent from products where id = v_old));

  insert into product_categories (org_id, name) values (v_org2, '__TEST_ cat') returning id into v_cat2;

  perform pg_temp.as_user(v_sales);
  perform pg_temp.chk('AC6 duplicate product blocked (case/space)', pg_temp.fails($q$select public.quick_add_item('product', 'grand  plus kent', 1, null, 'ro')$q$, '23505'));
  perform pg_temp.chk('AC6 duplicate spare blocked', pg_temp.fails($q$select public.quick_add_item('spare', 'MEMBRANE 80', 5)$q$, '23505'));
  perform pg_temp.chk('sales_admin cannot add opening stock', pg_temp.fails($q$select public.quick_add_item('spare', 'X1', 5, p_opening_stock => 2)$q$, '42501'));
  perform pg_temp.chk('price 0 blocked', pg_temp.fails($q$select public.quick_add_item('spare', 'X2', 0)$q$, '22023'));
  perform pg_temp.chk('price NaN blocked', pg_temp.fails($q$select public.quick_add_item('spare', 'X2', 'NaN')$q$, '22023'));
  perform pg_temp.chk('blank name blocked', pg_temp.fails($q$select public.quick_add_item('spare', '   ', 5)$q$, '22023'));
  perform pg_temp.chk('bad HSN blocked', pg_temp.fails($q$select public.quick_add_item('spare', 'X3', 5, '12ab')$q$, '22023'));
  perform pg_temp.chk('gift type blocked', pg_temp.fails($q$select public.quick_add_item('gift', 'X4', 5)$q$, '22023'));
  perform pg_temp.chk('product line required', pg_temp.fails($q$select public.quick_add_item('product', 'X5', 5)$q$, '22023'));
  perform pg_temp.chk('another org''s category blocked', pg_temp.fails(format($q$select public.quick_add_item('product', 'X6', 5, null, 'ro', %L)$q$, v_cat2), '22023'));
  perform pg_temp.chk('sales_admin still cannot insert products directly', pg_temp.fails(format($q$insert into products (org_id, name, category, price) values (%L, 'X7', 'ro', 5)$q$, v_org), '42501'));
  perform pg_temp.as_user(v_tech);
  perform pg_temp.chk('AC5 technician refused', pg_temp.fails($q$select public.quick_add_item('spare', 'X8', 5)$q$, '42501'));
  perform pg_temp.as_pg(); perform pg_temp.as_user(v_cust);
  perform pg_temp.chk('AC5 customer refused', pg_temp.fails($q$select public.quick_add_item('spare', 'X8', 5)$q$, '42501'));
  perform pg_temp.as_pg(); perform pg_temp.as_user(v_off);
  perform pg_temp.chk('AC5 inactive staff refused', pg_temp.fails($q$select public.quick_add_item('spare', 'X8', 5)$q$, '42501'));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 anon has no execute', not has_function_privilege('anon', 'public.quick_add_item(public.item_type,text,numeric,text,public.brand_category,uuid,integer,integer)', 'execute'));
  perform pg_temp.chk('nothing leaked into another org', not exists (select 1 from products where org_id = v_org2) and not exists (select 1 from spares where org_id = v_org2));

  raise exception 'RESULTS%', E'\n' || (select string_agg(l.line, E'\n' order by l.n) from pg_temp.res l);
end $t$;
