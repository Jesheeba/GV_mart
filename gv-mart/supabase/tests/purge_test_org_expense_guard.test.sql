-- DB tests for 20270121100000_purge_test_org_expense_guard (build-docs/features/purge-test-organisation-fix.md).
-- Run ONLY after the migration, in the same request/transaction. Ends in an unconditional RAISE, so
-- everything rolls back. Throwaway __TEST_ organisations only.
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
  v_org uuid; v_org2 uuid; v_org3 uuid; v_real_sys int; v_master uuid; v_brand uuid; v_model uuid; v_pcat uuid;
  v_sys uuid; v_nonsys uuid; n int; v_err text; v_ok boolean;
begin
  select count(*) into v_real_sys from expense_categories e join organizations o on o.id = e.org_id
    where e.is_system and o.name not like '\_\_TEST\_%' escape '\';

  -- ---------- AC1: a brand-new (empty) test organisation can be purged ----------
  insert into organizations (name) values ('__TEST_purge_empty') returning id into v_org;
  select count(*) into n from expense_categories where org_id = v_org and is_system;
  perform pg_temp.chk('Setup: a new org is seeded with system expense categories', n > 0, n::text);
  begin perform purge_test_organisation(v_org); v_ok := true; v_err := '';
  exception when others then v_ok := false; v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 purge_test_organisation succeeds on a fresh org', v_ok, v_err);
  perform pg_temp.chk('AC1 org row gone', not exists (select 1 from organizations where id = v_org));
  perform pg_temp.chk('AC1 its expense categories gone', not exists (select 1 from expense_categories where org_id = v_org));
  perform pg_temp.chk('AC1 its product categories + lead sources gone',
    not exists (select 1 from product_categories where org_id = v_org) and not exists (select 1 from lead_sources where org_id = v_org));
  perform pg_temp.chk('AC1 purge flag cleared afterwards', coalesce(current_setting('app.audit_purge_ok', true), '') = '');

  -- ---------- AC2: an org with a master, master data and audit rows can be purged ----------
  insert into organizations (name) values ('__TEST_purge_used') returning id into v_org2;
  v_master := pg_temp.mkuser('master', v_org2);
  insert into brands (org_id, name, category) values (v_org2, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org2, v_brand, '__TEST_ model') returning id into v_model;
  v_pcat := (select id from product_categories where org_id = v_org2 and name = 'Softener');
  insert into products (org_id, name, category, brand_id, model_id, price, product_category_id)
    values (v_org2, '__TEST_ RO', 'ro', v_brand, v_model, 1000, v_pcat);
  insert into expense_categories (org_id, name, is_system) values (v_org2, '__TEST_ custom expense', false);
  select count(*) into n from audit_log where org_id = v_org2;
  perform pg_temp.chk('Setup: used org has audit rows', n > 0, n::text);
  begin perform purge_test_organisation(v_org2); v_ok := true; v_err := '';
  exception when others then v_ok := false; v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 purge succeeds on an org with users, products, categories, audit rows', v_ok, v_err);
  perform pg_temp.chk('AC2 nothing left for that org',
    not exists (select 1 from organizations where id = v_org2) and not exists (select 1 from expense_categories where org_id = v_org2)
    and not exists (select 1 from products where org_id = v_org2) and not exists (select 1 from audit_log where org_id = v_org2));

  -- ---------- AC3: the system-category lock is unchanged everywhere else ----------
  insert into organizations (name) values ('__TEST_purge_guard') returning id into v_org3;
  v_sys := (select id from expense_categories where org_id = v_org3 and is_system limit 1);
  insert into expense_categories (org_id, name, is_system) values (v_org3, '__TEST_ deletable', false) returning id into v_nonsys;

  begin delete from expense_categories where id = v_sys; v_ok := false; v_err := 'deleted';
  exception when others then v_ok := sqlerrm like '%system category cannot be deleted%'; v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 direct delete of a system category (owner role, no flag) still refused', v_ok, v_err);

  perform set_config('app.audit_purge_ok', '1', true);
  begin delete from expense_categories where id = v_sys; v_ok := false; v_err := 'deleted';
  exception when others then v_ok := sqlerrm like '%system category cannot be deleted%'; v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 flag set but org still exists: still refused', v_ok, v_err);

  v_master := pg_temp.mkuser('master', v_org3);
  perform pg_temp.as_user(v_master);
  perform set_config('app.audit_purge_ok', '1', true);
  begin delete from expense_categories where id = v_sys; get diagnostics n = row_count; v_ok := n = 0; v_err := n::text || ' row(s)';
  exception when others then v_ok := true; v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform set_config('app.audit_purge_ok', '', true);
  perform pg_temp.chk('AC3 signed-in master with the flag set cannot delete a system category', v_ok, v_err);
  perform pg_temp.chk('AC3 that system category still exists', exists (select 1 from expense_categories where id = v_sys));

  begin update expense_categories set name = '__TEST_ renamed' where id = v_sys; v_ok := false; v_err := 'renamed';
  exception when others then v_ok := sqlerrm like '%cannot be renamed%'; v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 renaming a system category still refused', v_ok, v_err);

  begin delete from expense_categories where id = v_nonsys; get diagnostics n = row_count; v_ok := n = 1; v_err := n::text;
  exception when others then v_ok := false; v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 a non-system category can still be deleted', v_ok, v_err);

  -- ---------- AC4: purge still refuses real organisations and outside callers ----------
  update organizations set name = 'Not a test org' where id = v_org3;
  begin perform purge_test_organisation(v_org3); v_ok := false; v_err := 'purged';
  exception when others then v_ok := sqlerrm like '%is not a __TEST_ organisation%'; v_err := sqlerrm; end;
  perform pg_temp.chk('AC4 purge refuses an org not named __TEST_', v_ok, v_err);
  perform pg_temp.chk('AC4 anon / authenticated cannot run purge_test_organisation',
    not has_function_privilege('anon', 'public.purge_test_organisation(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.purge_test_organisation(uuid)', 'execute'));
  perform pg_temp.chk('AC4 anon / authenticated cannot run the guard function',
    not has_function_privilege('anon', 'public._guard_expense_category_system_locked()', 'execute')
    and not has_function_privilege('authenticated', 'public._guard_expense_category_system_locked()', 'execute'));

  select count(*) into n from expense_categories e join organizations o on o.id = e.org_id
    where e.is_system and o.name not like '\_\_TEST\_%' escape '\' and o.id <> v_org3;
  perform pg_temp.chk('AC4 real organisations'' system categories untouched', n = v_real_sys, n || ' vs ' || v_real_sys);
end $t$;

do $r$
declare v_out text; v_fail int;
begin
  select string_agg(line, E'\n' order by n), count(*) filter (where line like 'FAIL%') into v_out, v_fail from pg_temp.res;
  raise exception E'TEST RESULTS (rolled back) — % fail(s)\n%', v_fail, v_out;
end $r$;
