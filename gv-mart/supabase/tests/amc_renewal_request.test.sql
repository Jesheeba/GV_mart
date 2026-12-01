-- DB tests for 20270125120000_amc_renewal_request_no_fake_payment (build-docs/features/audit-amc-renewal-request.md AC1-AC4).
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

do $t$
declare
  v_org uuid; v_custu uuid; v_custu2 uuid; v_c uuid; v_c2 uuid; v_brand uuid; v_model uuid; v_prod uuid; v_plan uuid;
  v_r jsonb; v_inv record; v_body text;
begin
  insert into organizations (name) values ('__TEST_amcreq') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_custu := pg_temp.mkuser('customer', v_org);
  v_custu2 := pg_temp.mkuser('customer', v_org);
  insert into customers (org_id, name, mobile, primary_profile_id) values (v_org, '__TEST_ amcreq one', '5550200001', v_custu) returning id into v_c;
  insert into customers (org_id, name, mobile, primary_profile_id) values (v_org, '__TEST_ amcreq two', '5550200002', v_custu2) returning id into v_c2;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_prod;
  insert into amc_plans (org_id, name, years, price, visits_per_year) values (v_org, '__TEST_ Silver', 1, 3000, 2) returning id into v_plan;

  -- AC1 new app: no payment reference at all -> renewal created, invoice unpaid, no transaction id
  perform pg_temp.as_user(v_custu);
  v_r := public.renew_amc_plan(p_org_id => v_org, p_product_id => v_prod, p_plan_id => v_plan);
  perform pg_temp.as_pg();
  select * into v_inv from public.invoices where id = (v_r ->> 'invoice_id')::uuid;
  perform pg_temp.chk('AC1 renewal without a reference succeeds (contract created)', (v_r ->> 'contract_id') is not null);
  perform pg_temp.chk('AC1 invoice is unpaid: amount_paid 0, status not paid', v_inv.amount_paid = 0 and v_inv.payment_status::text <> 'paid',
    v_inv.amount_paid::text || ' / ' || v_inv.payment_status::text);
  perform pg_temp.chk('AC1 invoice has no transaction id and says payment is to be collected',
    v_inv.txn_id is null and v_inv.payment_description ilike '%payment to be collected%', coalesce(v_inv.txn_id, 'null'));

  -- AC2 old app build still sends a fake reference: accepted, but never stored as a transaction id
  perform pg_temp.as_user(v_custu2);
  v_r := public.renew_amc_plan(v_org, v_prod, v_plan, 'SIMULATED-1764570000000');
  perform pg_temp.as_pg();
  select * into v_inv from public.invoices where id = (v_r ->> 'invoice_id')::uuid;
  perform pg_temp.chk('AC2 an old build''s SIMULATED reference is ignored (txn_id null, amount_paid 0)', v_inv.txn_id is null and v_inv.amount_paid = 0,
    coalesce(v_inv.txn_id, 'null'));

  -- AC3 staff notification is readable and says payment is to be collected
  select body into v_body from public.notifications where org_id = v_org and type = 'amc_renewed' order by created_at desc limit 1;
  perform pg_temp.chk('AC3 staff notification: no mojibake, says payment to be collected',
    v_body is not null and v_body not like '%â€%' and v_body like '%payment to be collected%' and v_body not like '%SIMULATED%', coalesce(v_body, 'none'));

  -- AC4 grants unchanged: customers (authenticated) can call it, anon cannot
  perform pg_temp.chk('AC4 authenticated keeps execute, anon has none',
    has_function_privilege('authenticated', 'public.renew_amc_plan(uuid, uuid, uuid, text, integer, text, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.renew_amc_plan(uuid, uuid, uuid, text, integer, text, uuid)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
