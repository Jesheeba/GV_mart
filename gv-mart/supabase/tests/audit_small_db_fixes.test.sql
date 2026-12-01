-- DB tests for 20270125160000_audit_small_db_fixes (build-docs/features/audit-small-fixes.md AC1-AC3).
-- Rehearsal only (migration + this file, one request, ends in RAISE, rolls back). Throwaway __TEST_ organisations.
create temp table res (n serial, line text);
grant all on res to public;
grant usage on sequence res_n_seq to public;
create temp table if not exists src_before as  -- the rehearsal creates it BEFORE the migration; this is only a fallback
  select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('create_sale', '_auto_assign_ticket_internal');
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
declare v_org uuid; v_org2 uuid; v_tp uuid; v_tech uuid; e text; n int;
begin
  insert into organizations (name) values ('__TEST_smallfix') returning id into v_org;
  insert into organizations (name) values ('__TEST_smallfix_other') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  v_tp := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true) returning id into v_tech;

  -- AC1 a technician can still log a lead in their own organisation
  perform pg_temp.as_user(v_tp);
  e := pg_temp.raises(format('insert into leads (org_id, name, owner_id) values (%L, %L, %L)', v_org, '__TEST_ own lead', v_tech));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 technician inserts a lead in their own org', e is null, coalesce(e, ''));
  -- AC2 but not into another organisation
  perform pg_temp.as_user(v_tp);
  e := pg_temp.raises(format('insert into leads (org_id, name, owner_id) values (%L, %L, %L)', v_org2, '__TEST_ foreign lead', v_tech));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 technician cannot insert a lead into another org', e like '%row-level security%', coalesce(e, 'no error'));
  select count(*) into n from leads where org_id = v_org2;
  perform pg_temp.chk('AC2 nothing landed in the other org', n = 0, n::text);

  -- AC3 no public function keeps the mojibake, and create_sale / _auto_assign_ticket_internal changed ONLY by it
  perform pg_temp.chk('AC3 no public function contains the broken dash any more',
    not exists (select 1 from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.prosrc ~ 'â€[”“™]'));
  perform pg_temp.chk('AC3 create_sale and _auto_assign_ticket_internal differ only by the replaced characters',
    (select bool_and(replace(replace(replace(b.prosrc, 'â€”', '—'), 'â€“', '–'), 'â€™', '’') = p.prosrc)
       from pg_temp.src_before b join pg_proc p on p.proname = b.proname join pg_namespace ns on ns.oid = p.pronamespace and ns.nspname = 'public'));
  perform pg_temp.chk('AC3 grants on create_sale unchanged (authenticated can still call it)',
    exists (select 1 from pg_proc p where p.proname = 'create_sale' and has_function_privilege('authenticated', p.oid, 'execute')));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
