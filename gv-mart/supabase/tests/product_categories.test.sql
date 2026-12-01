-- DB tests for 20270115100000_product_categories (build-docs/features/product-categories.md, Phase 1).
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
  v_org uuid; v_org2 uuid; v_master uuid; v_master2 uuid; v_sales uuid; v_tech uuid; v_ops uuid;
  v_brand uuid; v_model uuid; v_prod uuid; v_def uuid; v_custom uuid; v_other_org_cat uuid;
  n int; v_err text; v_ok boolean;
begin
  -- ---------- AC1: every existing org seeded ----------
  select count(*) into n from organizations o
    where (select count(*) from product_categories c where c.org_id = o.id and c.is_default) <> 7;
  perform pg_temp.chk('AC1 every existing org has exactly 7 default categories', n = 0, n || ' orgs off');
  select count(*) into n from product_categories c where c.is_default and c.name not in
    ('Domestic RO','Commercial RO','Softener','Multi Grade Filter','Scale Remover','Water Conditioner','Water Ionizer');
  perform pg_temp.chk('AC1 default names are exactly the 7 agreed', n = 0, n::text);

  -- ---------- setup: two throwaway orgs (trigger must seed them) ----------
  insert into organizations (name) values ('__TEST_product_categories') returning id into v_org;
  insert into organizations (name) values ('__TEST_product_categories_2') returning id into v_org2;
  select count(*) into n from product_categories where org_id = v_org and is_default;
  perform pg_temp.chk('AC1 a new org gets the 7 defaults via trigger', n = 7, n::text);

  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_tech := pg_temp.mkuser('technician', v_org);
  v_master2 := pg_temp.mkuser('master', v_org2);
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 1000) returning id into v_prod;
  select id into v_def from product_categories where org_id = v_org and name = 'Softener';
  select id into v_other_org_cat from product_categories where org_id = v_org2 and name = 'Softener';

  -- ---------- AC2 / AC4: master adds; duplicates + blanks rejected ----------
  perform pg_temp.as_user(v_master);
  insert into product_categories (org_id, name) values (v_org, 'Iron Remover') returning id into v_custom;
  perform pg_temp.chk('AC2 master can add a category', v_custom is not null);
  select count(*) into n from product_categories where org_id = v_org;
  perform pg_temp.chk('AC2 master sees own org categories (7 + 1)', n = 8, n::text);

  begin insert into product_categories (org_id, name) values (v_org, 'softener'); v_ok := false;
  exception when unique_violation then v_ok := true; end;
  perform pg_temp.chk('AC4 duplicate name in other case rejected', v_ok);
  begin insert into product_categories (org_id, name) values (v_org, '   '); v_ok := false;
  exception when check_violation then v_ok := true; end;
  perform pg_temp.chk('AC4 blank name rejected', v_ok);
  begin insert into product_categories (org_id, name) values (v_org, ' Padded '); v_ok := false;
  exception when check_violation then v_ok := true; end;
  perform pg_temp.chk('AC4 untrimmed name rejected', v_ok);
  begin insert into product_categories (org_id, name) values (v_org, repeat('x', 61)); v_ok := false;
  exception when check_violation then v_ok := true; end;
  perform pg_temp.chk('AC4 name over 60 chars rejected', v_ok);

  -- master may rename / switch off a default, but not mark or unmark defaults
  update product_categories set name = 'Water Softener', is_active = true where id = v_def;
  get diagnostics n = row_count;
  perform pg_temp.chk('AC6 master can rename a default', n = 1);
  begin update product_categories set is_default = false where id = v_def; v_ok := false;
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.chk('AC6 master cannot change is_default', v_ok);
  begin insert into product_categories (org_id, name, is_default) values (v_org, 'Fake Default', true); v_ok := false;
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.chk('AC6 master cannot insert a default', v_ok);

  -- ---------- product link ----------
  update products set product_category_id = v_def where id = v_prod;
  get diagnostics n = row_count;
  perform pg_temp.chk('AC2 master can set a product category', n = 1);
  begin update products set product_category_id = v_other_org_cat where id = v_prod; v_ok := false;
  exception when foreign_key_violation then v_ok := true; when others then v_ok := sqlstate = '42501'; end;
  perform pg_temp.chk('Cross-org category on a product rejected', v_ok);

  -- ---------- AC6: delete rules ----------
  delete from product_categories where id = v_def;
  get diagnostics n = row_count;
  perform pg_temp.chk('AC6 a default category cannot be deleted (0 rows)', n = 0, n::text);
  perform pg_temp.as_pg();
  begin delete from product_categories where id = v_def; v_ok := false;
  exception when foreign_key_violation then v_ok := true; end;
  perform pg_temp.chk('AC6 a category used by a product cannot be deleted (even by owner role)', v_ok);
  perform pg_temp.as_user(v_master);
  delete from product_categories where id = v_custom;
  get diagnostics n = row_count;
  perform pg_temp.chk('AC6 master can delete an unused custom category', n = 1);

  -- ---------- AC5: other roles / orgs ----------
  perform pg_temp.as_user(v_sales);
  select count(*) into n from product_categories where org_id = v_org;
  perform pg_temp.chk('AC5 sales_admin can read categories', n = 7, n::text);
  begin insert into product_categories (org_id, name) values (v_org, 'Sales Try'); v_ok := false;
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.chk('AC5 sales_admin cannot add', v_ok);
  update product_categories set name = 'Hacked' where id = v_def;
  get diagnostics n = row_count;
  perform pg_temp.chk('AC5 sales_admin cannot rename (0 rows)', n = 0, n::text);

  perform pg_temp.as_user(v_ops);
  begin insert into product_categories (org_id, name) values (v_org, 'Ops Try'); v_ok := false;
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.chk('AC5 operation_admin cannot add', v_ok);

  perform pg_temp.as_user(v_tech);
  begin insert into product_categories (org_id, name) values (v_org, 'Tech Try'); v_ok := false;
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.chk('AC5 technician cannot add', v_ok);
  delete from product_categories where org_id = v_org and not is_default;
  get diagnostics n = row_count;
  perform pg_temp.chk('AC5 technician cannot delete (0 rows)', n = 0, n::text);

  perform pg_temp.as_user(v_master2);
  select count(*) into n from product_categories where org_id = v_org;
  perform pg_temp.chk('AC5 another org master sees none of this org', n = 0, n::text);
  begin insert into product_categories (org_id, name) values (v_org, 'Cross Org'); v_ok := false;
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.chk('AC5 another org master cannot add into this org', v_ok);
  perform pg_temp.as_pg();

  -- ---------- grants ----------
  perform pg_temp.chk('AC5 anon has no select on product_categories', not has_table_privilege('anon', 'public.product_categories', 'select'));
  perform pg_temp.chk('AC5 anon cannot execute seed_product_categories', not has_function_privilege('anon', 'public.seed_product_categories(uuid)', 'execute'));
  perform pg_temp.chk('AC5 authenticated cannot execute seed_product_categories', not has_function_privilege('authenticated', 'public.seed_product_categories(uuid)', 'execute'));
  perform pg_temp.chk('AC5 anon cannot execute trg_seed_product_categories', not has_function_privilege('anon', 'public.trg_seed_product_categories()', 'execute'));
  perform pg_temp.chk('RLS enabled on product_categories', (select relrowsecurity from pg_class where oid = 'public.product_categories'::regclass));

  -- ---------- AC7: product line untouched ----------
  perform pg_temp.chk('AC7 products.category is still the brand_category enum',
    (select format_type(atttypid, atttypmod) from pg_attribute where attrelid = 'public.products'::regclass and attname = 'category') = 'brand_category');
  select count(*) into n from products where product_category_id is not null and org_id not in (v_org);
  perform pg_temp.chk('Existing products start as Not set', n = 0, n::text);

  -- ---------- cleanup path: an org cascade removes products and their category in ONE statement. With
  -- NO ACTION (not RESTRICT) that must succeed. Simulated directly: purge_test_organisation itself is
  -- already broken on any fresh org by expense_categories' system-row guard (pre-existing, 2026-11-30 baseline).
  v_custom := (select id from product_categories where org_id = v_org and name = 'Water Softener');
  begin
    with d as (delete from products where id = v_prod returning 1)
    delete from product_categories where id = v_custom and exists (select 1 from d);
    get diagnostics n = row_count; v_ok := n = 1; v_err := n::text;
  exception when others then v_ok := false; v_err := sqlerrm; end;
  perform pg_temp.chk('Product + its category deleted in one statement (org-cascade shape) succeeds', v_ok, v_err);
end $t$;

do $r$
declare v_out text; v_fail int;
begin
  select string_agg(line, E'\n' order by n), count(*) filter (where line like 'FAIL%') into v_out, v_fail from pg_temp.res;
  raise exception E'TEST RESULTS (rolled back) — % fail(s)\n%', v_fail, v_out;
end $r$;
