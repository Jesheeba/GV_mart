-- DB tests for 20270125100000_segment_rpc_org_guard. Names map to build-docs/features/audit-segment-rpc-guard.md (AC1..AC6).
-- Run only through the rehearsal builder (migration + this file, one request). Ends in an unconditional RAISE so everything
-- rolls back. Throwaway __TEST_ organisations only.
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
exception when others then return sqlstate || ' ' || sqlerrm; end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_master2 uuid; v_sales uuid; v_tech uuid; v_cust_user uuid;
  v_tree text := '''{"op":"and","conditions":[]}''::jsonb';
  e text; n int; i int;
begin
  insert into organizations (name) values ('__TEST_segguard') returning id into v_org;
  insert into organizations (name) values ('__TEST_segguard_other') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_master2 := pg_temp.mkuser('master', v_org2);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tech := pg_temp.mkuser('technician', v_org);
  v_cust_user := pg_temp.mkuser('customer', v_org);
  for i in 1..60 loop
    insert into customers (org_id, name, mobile) values (v_org, '__TEST_ seg ' || i, '94000' || lpad(i::text, 5, '0'));
  end loop;

  -- AC1 the master of the organisation still gets count, preview and field values
  perform pg_temp.as_user(v_master);
  n := public.audience_segment_match_count(v_org, '{"op":"and","conditions":[]}'::jsonb);
  perform pg_temp.chk('AC1 master of own org: match_count works', n = 60, n::text);
  select count(*) into n from public.audience_segment_match_preview(v_org, '{"op":"and","conditions":[]}'::jsonb, 5);
  perform pg_temp.chk('AC1 master of own org: match_preview works', n = 5, n::text);
  e := pg_temp.raises(format('select * from public.audience_segment_field_values(%L, %L, %L)', v_org, 'customer.tag', ''));
  perform pg_temp.chk('AC1 master of own org: field_values works', e is null, coalesce(e, ''));
  -- AC5 preview is capped at 50 rows whatever the caller asks for
  select count(*) into n from public.audience_segment_match_preview(v_org, '{"op":"and","conditions":[]}'::jsonb, 1000000);
  perform pg_temp.chk('AC5 preview returns at most 50 rows', n = 50, n::text);
  perform pg_temp.as_pg();

  -- AC2 a master of ANOTHER organisation is refused on all three
  perform pg_temp.as_user(v_master2);
  e := pg_temp.raises(format('select public.audience_segment_match_count(%L, %s)', v_org, v_tree));
  perform pg_temp.chk('AC2 other-org master: match_count refused', e like '42501%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('select * from public.audience_segment_match_preview(%L, %s, 5)', v_org, v_tree));
  perform pg_temp.chk('AC2 other-org master: match_preview refused', e like '42501%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('select * from public.audience_segment_field_values(%L, %L, %L)', v_org, 'customer.tag', ''));
  perform pg_temp.chk('AC2 other-org master: field_values refused', e like '42501%', coalesce(e, 'no error'));
  perform pg_temp.as_pg();

  -- AC3 technician, customer and sales_admin of the SAME organisation are refused (preview is the PII path)
  perform pg_temp.as_user(v_tech);
  e := pg_temp.raises(format('select * from public.audience_segment_match_preview(%L, %s, 1000000)', v_org, v_tree));
  perform pg_temp.chk('AC3 technician: match_preview refused', e like '42501%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('select public.audience_segment_match_count(%L, %s)', v_org, v_tree));
  perform pg_temp.chk('AC3 technician: match_count refused', e like '42501%', coalesce(e, 'no error'));
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_cust_user);
  e := pg_temp.raises(format('select * from public.audience_segment_match_preview(%L, %s, 1000000)', v_org, v_tree));
  perform pg_temp.chk('AC3 customer login: match_preview refused', e like '42501%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('select * from public.audience_segment_field_values(%L, %L, %L)', v_org, 'customer.city', ''));
  perform pg_temp.chk('AC3 customer login: field_values refused', e like '42501%', coalesce(e, 'no error'));
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_sales);
  e := pg_temp.raises(format('select * from public.audience_segment_match_preview(%L, %s, 5)', v_org, v_tree));
  perform pg_temp.chk('AC3 sales_admin: match_preview refused (segments are master-only, like their RLS)', e like '42501%', coalesce(e, 'no error'));
  perform pg_temp.as_pg();

  -- AC4 anon has no EXECUTE; authenticated keeps EXECUTE (UI path unchanged)
  perform pg_temp.chk('AC4 anon cannot execute any of the three',
    not has_function_privilege('anon', 'public.audience_segment_match_count(uuid, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.audience_segment_match_preview(uuid, jsonb, integer)', 'execute')
    and not has_function_privilege('anon', 'public.audience_segment_field_values(uuid, text, text)', 'execute'));
  perform pg_temp.chk('AC4 authenticated keeps execute on all three',
    has_function_privilege('authenticated', 'public.audience_segment_match_count(uuid, jsonb)', 'execute')
    and has_function_privilege('authenticated', 'public.audience_segment_match_preview(uuid, jsonb, integer)', 'execute')
    and has_function_privilege('authenticated', 'public.audience_segment_field_values(uuid, text, text)', 'execute'));

  -- AC6 no SECURITY DEFINER function callable by authenticated takes p_org_id without checking it (allowlist = reviewed safe)
  select count(*) into n
  from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
  where ns.nspname = 'public' and p.prosecdef
    and pg_get_function_arguments(p.oid) ~* 'p_org_id uuid'
    and has_function_privilege('authenticated', p.oid, 'execute')
    and p.prosrc !~* 'current_org_id\(\)|_audience_segment_assert_access'
    and p.proname not in ('create_complaint_ticket_with_referrer', 'create_sale_with_referrer', 'sell_amc_plan_with_referrer',
                          'record_technician_arrival_address', 'record_technician_pin_correction', 'lead_next_working_day');
  perform pg_temp.chk('AC6 no unreviewed definer function trusts a caller-supplied p_org_id', n = 0, n::text);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
