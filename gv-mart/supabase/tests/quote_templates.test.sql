-- DB tests for 20270323100000_quote_templates (spec build-docs/features/quote-templates.md).
-- Run ONLY after the migration, in one request. Ends in an unconditional RAISE, so everything rolls back.
-- Throwaway __TEST_ organisation only. On the live DB: needs the owner to name it.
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


-- runs a statement as a user and returns the error text ('ok' when it worked); the statement's effects stay
create function pg_temp.try_as(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare v text := 'ok';
begin
  begin perform pg_temp.as_user(p_uid); execute p_sql; exception when others then v := sqlerrm; end;
  perform pg_temp.as_pg();
  return v;
end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; m uuid; s uuid; tech uuid; m2 uuid; v_c uuid; v_brand uuid; v_model uuid; p uuid; q uuid; x text; n int; cl uuid; j jsonb;
  tpl text := '{"specs":[{"text":" Tank ","qty":1},{"text":"Resin 25 L"},{"text":"  "}],"inclusions":["Fitting"],"exclusions":["Plumbing"],"clauses":[{"kind":"delivery","title":"Delivery","body":"7 days"}],"advance":{"type":"percent","value":40}}';
begin
  insert into organizations (name) values ('__TEST_quote_tpl') returning id into v_org;
  insert into organizations (name) values ('__TEST_quote_tpl2') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  m := pg_temp.mkuser('master', v_org); s := pg_temp.mkuser('sales_admin', v_org); tech := pg_temp.mkuser('technician', v_org); m2 := pg_temp.mkuser('master', v_org2);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ tpl', '5550400012') returning id into v_c;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ Softener', 'ro', v_brand, v_model, 48000) returning id into p;

  perform pg_temp.chk('a new product starts with an empty template', (select quote_template = '{}' from products where id = p));
  perform pg_temp.chk('every older organisation got 3 starter clauses, none printed by default',
    not exists (select 1 from organizations o where o.id not in (v_org, v_org2)
                 and (select count(*) filter (where not is_default) from quote_clauses c where c.org_id = o.id) <> 3));

  -- AC4: master writes, others do not
  x := pg_temp.try_as(m, format('update products set quote_template = %L where id = %L', tpl, p));
  select quote_template into j from products where id = p;
  perform pg_temp.chk('master saves a template; it is trimmed and blank rows are dropped',
    x = 'ok' and j -> 'specs' = '[{"text":"Tank","qty":1},{"text":"Resin 25 L"}]' and j -> 'advance' = '{"type":"percent","value":40}', x || ' ' || j::text);
  x := pg_temp.try_as(s, format('update products set quote_template = ''{}'' where id = %L', p));
  perform pg_temp.chk('sales admin cannot change a template', (select quote_template = j from products where id = p), x);
  x := pg_temp.try_as(tech, format('update products set quote_template = ''{}'' where id = %L', p));
  perform pg_temp.chk('technician cannot change a template', (select quote_template = j from products where id = p), x);
  x := pg_temp.try_as(m2, format('update products set quote_template = ''{}'' where id = %L', p));
  perform pg_temp.chk('master of another org cannot change a template', (select quote_template = j from products where id = p), x);

  -- bad templates
  x := pg_temp.try_as(m, format('update products set quote_template = ''{"specs":[{"text":"a","price":5}]}'' where id = %L', p));
  perform pg_temp.chk('AC1: a price on a spec row is refused', x like '%only text and quantity%', x);
  x := pg_temp.try_as(m, format('update products set quote_template = ''{"extras":[]}'' where id = %L', p));
  perform pg_temp.chk('unknown field refused', x like '%unknown field extras%', x);
  x := pg_temp.try_as(m, format('update products set quote_template = ''[]'' where id = %L', p));
  perform pg_temp.chk('a list instead of an object refused', x like '%must be an object%', x);
  x := pg_temp.try_as(m, format('update products set quote_template = ''{"advance":{"type":"percent","value":101}}'' where id = %L', p));
  perform pg_temp.chk('advance over 100 percent refused', x like '%at most 100 percent%', x);
  x := pg_temp.try_as(m, format('update products set price = 48001 where id = %L', p));
  perform pg_temp.chk('an ordinary product edit still works and keeps the template', x = 'ok' and (select quote_template = j and price = 48001 from products where id = p), x);

  -- default advance
  x := pg_temp.try_as(m, format('update settings set quote_advance_type = ''percent'', quote_advance_value = 40 where org_id = %L', v_org));
  perform pg_temp.chk('master sets the default advance', x = 'ok' and (select quote_advance_value = 40 from settings where org_id = v_org), x);
  x := pg_temp.try_as(s, format('update settings set quote_advance_value = 10 where org_id = %L', v_org));
  perform pg_temp.chk('sales admin cannot change it', (select quote_advance_value = 40 from settings where org_id = v_org), x);
  x := pg_temp.try_as(m, format('update settings set quote_advance_value = 101 where org_id = %L', v_org));
  perform pg_temp.chk('over 100 percent refused', x like '%settings_quote_advance_valid%', x);
  x := pg_temp.try_as(m, format('update settings set quote_advance_value = null where org_id = %L', v_org));
  perform pg_temp.chk('a type without a value refused', x like '%settings_quote_advance_valid%', x);
  x := pg_temp.try_as(m, format('update settings set quote_advance_type = null, quote_advance_value = null where org_id = %L', v_org));
  perform pg_temp.chk('default advance can be cleared', x = 'ok', x);

  -- clauses
  x := pg_temp.try_as(m, format('insert into quote_clauses (org_id, kind, title, body) values (%L, ''delivery'', ''D'', ''3 days'')', v_org));
  select id into cl from quote_clauses where org_id = v_org;
  perform pg_temp.chk('master adds a clause', x = 'ok' and cl is not null, x);
  x := pg_temp.try_as(s, format('insert into quote_clauses (org_id, title, body) values (%L, ''X'', ''x'')', v_org));
  perform pg_temp.chk('sales admin cannot add', x like '%row-level security%', x);
  x := pg_temp.try_as(s, format('update quote_clauses set body = ''x'' where id = %L', cl));
  x := pg_temp.try_as(s, format('delete from quote_clauses where id = %L', cl));
  perform pg_temp.chk('sales admin cannot edit or delete', (select body = '3 days' from quote_clauses where id = cl), x);
  x := pg_temp.try_as(m, format('insert into quote_clauses (org_id, title, body) values (%L, ''X'', ''x'')', v_org2));
  perform pg_temp.chk('master cannot add to another org', x like '%row-level security%', x);
  x := pg_temp.try_as(m, format('insert into quote_clauses (org_id, title, body) values (%L, ''X'', ''  '')', v_org));
  perform pg_temp.chk('blank text refused', x like '%body_check%', x);
  perform pg_temp.as_user(s); select count(*) into n from quote_clauses; perform pg_temp.as_pg();
  perform pg_temp.chk('sales admin reads only own org clauses', n = 1, n::text);
  perform pg_temp.as_user(m2); select count(*) into n from quote_clauses; perform pg_temp.as_pg();
  perform pg_temp.chk('another org sees none of them', n = 0, n::text);
  perform pg_temp.chk('anon has no access; the trigger function is closed',
    not has_table_privilege('anon', 'public.quote_clauses', 'select') and not has_function_privilege('authenticated', 'public._trg_clean_quote_template()', 'execute')
    and not has_function_privilege('anon', 'public._trg_clean_quote_template()', 'execute'));

  -- AC3: a quote keeps its copy
  perform pg_temp.as_user(s);
  q := create_quotation(v_org, v_c, null, jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p, 'qty', 1, 'details', j - 'advance')),
                        p_content => jsonb_build_object('advance', j -> 'advance'));
  perform pg_temp.as_pg();
  update products set quote_template = '{"specs":[{"text":"changed"}]}' where id = p;
  perform pg_temp.chk('AC3: a template fits on a quote, and a later template edit does not change it',
    (select details = j - 'advance' from quotation_items where quotation_id = q));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
