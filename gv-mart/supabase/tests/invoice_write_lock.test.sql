-- DB tests for 20270125140000_invoice_write_lock (build-docs/features/audit-invoice-write-lock.md AC1-AC4).
-- Rehearsal only (migration + this file, one request, ends in RAISE, rolls back). Throwaway __TEST_ organisation.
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
create function pg_temp.raises(p_sql text) returns text language plpgsql as $f$
begin execute p_sql; return null;
exception when others then return sqlerrm; end $f$;

do $t$
declare
  v_org uuid; v_sales uuid; v_master uuid; v_c uuid; v_brand uuid; v_model uuid; v_prod uuid; v_plan uuid; v_r jsonb; v_inv uuid; e text; n int;
begin
  insert into organizations (name) values ('__TEST_invlock') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_master := pg_temp.mkuser('master', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ invlock', '5550300001') returning id into v_c;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_prod;
  insert into amc_plans (org_id, name, years, price, visits_per_year) values (v_org, '__TEST_ Silver', 1, 3000, 2) returning id into v_plan;

  -- AC1 the sanctioned path still works for sales staff (SECURITY DEFINER create_sale)
  perform pg_temp.as_user(v_sales);
  v_r := public.create_sale(v_org, v_c, jsonb_build_object('amc', jsonb_build_object('product_id', v_prod, 'plan_id', v_plan), 'payment_method', 'cash'));
  perform pg_temp.as_pg();
  select id into v_inv from invoices where org_id = v_org order by created_at desc limit 1;
  perform pg_temp.chk('AC1 sales staff can still create a sale through create_sale', v_inv is not null);

  -- AC2 sales staff can still read invoices and items
  perform pg_temp.as_user(v_sales);
  select count(*) into n from invoices where id = v_inv;
  perform pg_temp.chk('AC2 sales staff still read the invoice', n = 1, n::text);
  select count(*) into n from invoice_items where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 sales staff still read the org''s invoice items (same count as the table owner sees)',
    n = (select count(*) from invoice_items where org_id = v_org), n::text);
  perform pg_temp.as_user(v_sales);

  -- AC3 direct writes are refused for sales and master alike
  e := pg_temp.raises(format('update invoices set total = 1, amount_paid = 1 where id = %L', v_inv));
  perform pg_temp.chk('AC3 sales cannot PATCH an invoice total/amount_paid', e like '%permission denied%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('delete from invoices where id = %L', v_inv));
  perform pg_temp.chk('AC3 sales cannot delete an invoice', e like '%permission denied%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('insert into invoices (org_id, customer_id, type, subtotal, total) values (%L, %L, %L, 1, 1)', v_org, v_c, 'amc'));
  perform pg_temp.chk('AC3 sales cannot insert an invoice directly', e like '%permission denied%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('update invoice_items set qty = qty where org_id = %L', v_org));
  perform pg_temp.chk('AC3 sales cannot rewrite invoice items', e like '%permission denied%', coalesce(e, 'no error'));
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_master);
  e := pg_temp.raises(format('update invoices set discount = 999 where id = %L', v_inv));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 master cannot PATCH an invoice directly either', e like '%permission denied%', coalesce(e, 'no error'));
  perform pg_temp.chk('AC3 the invoice is unchanged', (select total > 1 and discount <> 999 from invoices where id = v_inv));

  -- AC4 no write policy or client write grant remains
  perform pg_temp.chk('AC4 no INSERT/UPDATE/DELETE/ALL policy on invoices or invoice_items',
    not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('invoices', 'invoice_items') and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')));
  perform pg_temp.chk('AC4 authenticated has no write privilege on either table',
    not has_table_privilege('authenticated', 'public.invoices', 'insert,update,delete')
    and not has_table_privilege('authenticated', 'public.invoice_items', 'insert,update,delete'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
